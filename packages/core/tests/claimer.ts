// Child process for the concurrency test: claim issues until none are left.
import { openDb } from '@akoso/db';
import { lockOwner, newIssueServiceFromDb } from '../src';

const [path, worker] = process.argv.slice(2);
const db = openDb(path);
const issues = newIssueServiceFromDb({ DB: db });
const claimed: string[] = [];
for (;;) {
    const issue = issues.claimNext('p', lockOwner(`w${worker}`));
    if (!issue) break;
    claimed.push(issue.key);
    issues.release('p', issue.key, lockOwner(`w${worker}`), 'done');
}
db.close(true);
console.log(JSON.stringify(claimed));
