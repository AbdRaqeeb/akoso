// Child process for the concurrency test: many small write transactions.
import { nowIso } from '@akoso/shared';
import { openDb, writeTx } from '../src';

const [path, worker, count] = process.argv.slice(2);
const db = openDb(path);
for (let n = 0; n < Number(count); n++) {
    writeTx(db, () => {
        db.run('INSERT INTO activity (ts, project, kind, message) VALUES (?, ?, ?, ?)', [
            nowIso(),
            'p',
            'test',
            `${worker}:${n}`,
        ]);
    });
}
db.close(true);
