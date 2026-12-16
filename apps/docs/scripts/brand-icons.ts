/**
 * Turn the three logo JPEGs in assets/brand/source (white background) into
 * transparent PNGs, dark-mode variants, favicons and app icons.
 *
 *   bun apps/docs/scripts/brand-icons.ts /tmp/brand-out
 *
 * Then copy what you need: assets/brand/*.png (logos), apps/web/public (favicon.ico,
 * favicon-16/32.png, apple-touch-icon.png, icon-192/512.png), apps/docs/static/img.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';

const SRC = join(import.meta.dir, '../../../assets/brand/source');

const OUT = process.argv[2] ?? 'out';
mkdirSync(OUT, { recursive: true });

interface Raw {
    data: Buffer;
    width: number;
    height: number;
}

/** White background → alpha, un-mixing the white from edge pixels so they stay crisp on any colour. */
async function cutOut(file: string): Promise<Raw> {
    const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const { width, height } = info;
    // Background level from the four corners.
    const corner = (x: number, y: number) => {
        const i = (y * width + x) * 3;
        return Math.min(data[i], data[i + 1], data[i + 2]);
    };
    const bg = Math.min(corner(4, 4), corner(width - 5, 4), corner(4, height - 5), corner(width - 5, height - 5));
    const out = Buffer.alloc(width * height * 4);
    for (let p = 0; p < width * height; p++) {
        const r = data[p * 3];
        const g = data[p * 3 + 1];
        const b = data[p * 3 + 2];
        const lo = Math.min(r, g, b);
        // Anything as light as the background (minus JPEG noise) is background.
        let a = lo >= bg - 6 ? 0 : (bg - 6 - lo) / (bg - 6);
        a = Math.min(1, Math.max(0, a * 1.08)); // firm up solid areas
        const un = (c: number) => (a > 0 ? Math.round(Math.min(255, Math.max(0, (c - (1 - a) * bg) / a))) : 0);
        out[p * 4] = un(r);
        out[p * 4 + 1] = un(g);
        out[p * 4 + 2] = un(b);
        out[p * 4 + 3] = Math.round(a * 255);
    }
    return { data: out, width, height };
}

/** Navy wordmark (low colour) → near-white for dark backgrounds; the blue mark is left alone. */
function forDark(raw: Raw): Raw {
    const out = Buffer.from(raw.data);
    for (let p = 0; p < raw.width * raw.height; p++) {
        const r = out[p * 4];
        const g = out[p * 4 + 1];
        const b = out[p * 4 + 2];
        const chroma = Math.max(r, g, b) - Math.min(r, g, b);
        const light = (r + g + b) / 3;
        if (out[p * 4 + 3] > 0 && chroma < 45 && light < 140) {
            out[p * 4] = 243;
            out[p * 4 + 1] = 244;
            out[p * 4 + 2] = 246;
        }
    }
    return { ...raw, data: out };
}

const img = (raw: Raw) => sharp(raw.data, { raw: { width: raw.width, height: raw.height, channels: 4 } });

/** Trim to the drawing, then add `pad` (fraction of the longer side) all round; square if asked. */
async function trimmed(raw: Raw, pad: number, square: boolean): Promise<sharp.Sharp> {
    const { data, info } = await img(raw).trim({ threshold: 1 }).png().toBuffer({ resolveWithObject: true });
    const side = Math.max(info.width, info.height);
    const p = Math.round(side * pad);
    const w = square ? side : info.width;
    const h = square ? side : info.height;
    return sharp(data).extend({
        top: p + Math.floor((h - info.height) / 2),
        bottom: p + Math.ceil((h - info.height) / 2),
        left: p + Math.floor((w - info.width) / 2),
        right: p + Math.ceil((w - info.width) / 2),
        background: { r: 0, g: 0, b: 0, alpha: 0 },
    });
}

const save = async (s: sharp.Sharp, name: string, resize?: number) => {
    const pipe = resize ? sharp(await s.png().toBuffer()).resize(resize, resize, { kernel: 'lanczos3' }) : s;
    await pipe.png({ compressionLevel: 9, palette: false }).toFile(join(OUT, name));
    process.stdout.write(`${name}\n`);
};

/** Write a .ico holding PNG images (supported everywhere since Vista). */
function ico(pngs: { size: number; data: Buffer }[]): Buffer {
    const header = Buffer.alloc(6 + 16 * pngs.length);
    header.writeUInt16LE(0, 0);
    header.writeUInt16LE(1, 2);
    header.writeUInt16LE(pngs.length, 4);
    let offset = header.length;
    pngs.forEach(({ size, data }, i) => {
        const e = 6 + i * 16;
        header.writeUInt8(size >= 256 ? 0 : size, e);
        header.writeUInt8(size >= 256 ? 0 : size, e + 1);
        header.writeUInt16LE(1, e + 4); // planes
        header.writeUInt16LE(32, e + 6); // bpp
        header.writeUInt32LE(data.length, e + 8);
        header.writeUInt32LE(offset, e + 12);
        offset += data.length;
    });
    return Buffer.concat([header, ...pngs.map((p) => p.data)]);
}

const mark = await cutOut(join(SRC, 'akoso-mark.jpeg'));
const stacked = await cutOut(join(SRC, 'akoso-logo-stacked.jpeg'));
const horizontal = await cutOut(join(SRC, 'akoso-logo.jpeg'));

// Brand files.
await save(await trimmed(mark, 0.04, true), 'akoso-mark.png', 1024);
await save(await trimmed(stacked, 0.04, false), 'akoso-logo-stacked.png');
await save(await trimmed(forDark(stacked), 0.04, false), 'akoso-logo-stacked-dark.png');
await save(await trimmed(horizontal, 0.04, false), 'akoso-logo.png');
await save(await trimmed(forDark(horizontal), 0.04, false), 'akoso-logo-dark.png');

// Icons: tight square (small icons need every pixel).
const iconBase = await (await trimmed(mark, 0.02, true)).png().toBuffer();
const at = (size: number) => sharp(iconBase).resize(size, size, { kernel: 'lanczos3' }).png().toBuffer();
for (const size of [16, 32, 48, 192, 512]) {
    writeFileSync(join(OUT, `icon-${size}.png`), await at(size));
}
// Tab favicons: the mark on a white rounded tile, so it stays readable on dark tab bars.
const tile = async (size: number) => {
    const r = Math.round(size * 0.22);
    const bgSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="${size}" height="${size}" rx="${r}" fill="#fff"/></svg>`;
    const inset = Math.max(1, Math.round(size * 0.08));
    const markPx = await sharp(iconBase)
        .resize(size - inset * 2, size - inset * 2, { kernel: 'lanczos3' })
        .png()
        .toBuffer();
    return sharp(Buffer.from(bgSvg))
        .composite([{ input: markPx, gravity: 'center' }])
        .png()
        .toBuffer();
};
for (const size of [16, 32, 48]) writeFileSync(join(OUT, `favicon-${size}.png`), await tile(size));
writeFileSync(
    join(OUT, 'favicon.ico'),
    ico(await Promise.all([16, 32, 48].map(async (s) => ({ size: s, data: await tile(s) }))))
);
// Apple touch icon: opaque white, the mark inset (iOS rounds the corners itself).
const inner = await sharp(iconBase).resize(140, 140).png().toBuffer();
await sharp({ create: { width: 180, height: 180, channels: 4, background: '#ffffff' } })
    .composite([{ input: inner, gravity: 'center' }])
    .png()
    .toFile(join(OUT, 'apple-touch-icon.png'));
process.stdout.write('icons done\n');
