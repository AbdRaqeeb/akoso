/** Client-side mirror of the server's secret name rule (env var names, not AKOSO_*). */

const ENV_NAME = /^[A-Z][A-Z0-9_]*$/;

export function isValidSecretName(name: string): boolean {
    const value = name.trim();
    return value.length > 0 && value.length <= 128 && ENV_NAME.test(value) && !value.startsWith('AKOSO_');
}
