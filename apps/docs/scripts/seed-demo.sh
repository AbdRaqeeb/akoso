#!/usr/bin/env bash
# Build a throwaway Akoso install with two demo projects, for docs screenshots.
#
#   apps/docs/scripts/seed-demo.sh /tmp/akoso-demo
#   source /tmp/akoso-demo/env.sh && akoso_demo ui --port 4600
#
# Everything (config, database, worktrees, repos) lives under the given folder,
# so it never touches your real Akoso data. All agents use the mock runner.
set -euo pipefail

DIR=${1:?usage: seed-demo.sh <empty folder>}
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
rm -rf "$DIR"
mkdir -p "$DIR/repos" "$DIR/home"
DIR=$(cd "$DIR" && pwd)

cat >"$DIR/env.sh" <<EOF
export XDG_CONFIG_HOME="$DIR/xdg/config" XDG_DATA_HOME="$DIR/xdg/data" XDG_STATE_HOME="$DIR/xdg/state"
# An empty HOME too: "Other agent sessions" reads ~/.claude, and your own sessions must not reach the docs.
akoso_demo() { (cd "$ROOT" && HOME="$DIR/home" exec bun apps/cli/src/main.ts "\$@"); }
EOF
# shellcheck disable=SC1091
source "$DIR/env.sh"
A() { akoso_demo "$@"; }

make_repo() { # name, plan on stdin
    local r="$DIR/repos/$1"
    mkdir -p "$r/src" "$r/docs" "$r/.akoso/agents"
    git -C "$r" init -q -b main
    git -C "$r" config user.email demo@example.com
    git -C "$r" config user.name Demo
    printf '{ "name": "%s", "private": true, "scripts": { "lint": "true", "typecheck": "true", "test": "true" } }\n' "$1" >"$r/package.json"
    printf '# %s\n' "$1" >"$r/README.md"
    echo "export const hello = () => 'hi';" >"$r/src/index.ts"
    cat >"$r/docs/PLAN.md"
    git -C "$r" add -A
    git -C "$r" commit -qm init
}

make_repo acme-shop <<'PLAN'
# Plan

## M1 Storefront

- [x] **M1.1 Product list page** — show products from the catalog API
- [ ] **M1.2 Product detail page** — price, images, add to cart
- [ ] **M1.3 Cart drawer** — slide-out cart with quantities
- [ ] **M1.4 Checkout form** — address and payment step
- [ ] **M1.5 Order confirmation email** — send after checkout

## M2 Search

- [ ] **M2.1 Search box with suggestions** — debounce, keyboard nav
- [ ] **M2.2 Filters by price and category**
PLAN

make_repo acme-api <<'PLAN'
# Plan

## M1 Catalog API

- [ ] **M1.1 GET /products with paging**
- [ ] **M1.2 Product search endpoint**
- [ ] **M1.3 Rate limiting**
PLAN

for p in acme-shop acme-api; do
    A init "$DIR/repos/$p" >/dev/null
    for role in builder verifier researcher lead; do A config "$p" "agents.$role.runner" mock >/dev/null; done
    mkdir -p "$DIR/repos/$p/.akoso/skills/typescript"
    cat >"$DIR/repos/$p/.akoso/skills/typescript/SKILL.md" <<'SKILL'
---
name: typescript
description: House TypeScript style for Acme repos
---

Strict types, no `any`, small pure functions, tests next to the code.
SKILL
    cat >"$DIR/repos/$p/.akoso/agents/builder.md" <<'AGENT'
---
role: builder
runner: mock
manager: lead
skills: [typescript]
---

Write small, tested changes. Keep the diff focused on the task.
AGENT
    cat >"$DIR/repos/$p/.akoso/agents/reviewer.md" <<'AGENT'
---
role: verifier
runner: mock
manager: lead
---

Check the change against the acceptance criteria and the house style.
AGENT
    cat >"$DIR/repos/$p/.akoso/agents/lead.md" <<'AGENT'
---
role: lead
runner: mock
heartbeat: 60
wake_on: [assigned, commented, approved]
---

Break goals into small issues and keep the board moving.
AGENT
    git -C "$DIR/repos/$p" add -A
    git -C "$DIR/repos/$p" commit -qm "chore: add akoso config"
done
A sync --all >/dev/null

# First admin through /api/setup, the same call the /setup page makes.
PORT=${AKOSO_DEMO_PORT:-4600}
PASSWORD=$(openssl rand -hex 12)
echo "export AKOSO_DEMO_ADMIN=admin@example.com AKOSO_DEMO_PASSWORD=$PASSWORD" >>"$DIR/env.sh"
(cd "$ROOT" && HOME="$DIR/home" exec bun apps/cli/src/main.ts ui --host 127.0.0.1 --port "$PORT") >"$DIR/setup-ui.log" 2>&1 &
UI=$!
for _ in $(seq 50); do curl -sf "http://127.0.0.1:$PORT/api/health" >/dev/null && break; sleep 0.2; done
curl -sf -X POST "http://127.0.0.1:$PORT/api/setup" -H 'content-type: application/json' \
    -d "{\"name\":\"Ada Admin\",\"email\":\"admin@example.com\",\"password\":\"$PASSWORD\"}" >/dev/null || {
    kill "$UI"
    echo "setup failed; see $DIR/setup-ui.log" >&2
    exit 1
}
kill "$UI"
wait "$UI" 2>/dev/null || true
A user add sam@example.com --name "Sam Builder" >/dev/null
A access grant acme-shop sam@example.com member >/dev/null 2>&1 || true

# The portfolio's mission is goal #1; project goals hang under it.
A portfolio new "Acme" --description "Everything for the Acme store" --mission "Ship the Acme store by Q1" \
    --body "One store, fast checkout, good search." >/dev/null
A portfolio add-project acme acme-shop >/dev/null
A portfolio add-project acme acme-api >/dev/null
A goal new "Checkout that converts" -p acme-shop --parent 1 >/dev/null
A goal new "Fast, reliable catalog API" -p acme-api --parent 1 >/dev/null
for k in M1.2 M1.3 M1.4 M1.5; do A goal link "$k" 2 -p acme-shop >/dev/null; done
for k in M1.1 M1.2 M1.3; do A goal link "$k" 3 -p acme-api >/dev/null; done

A issue new "Add order history page" -p acme-shop --label feature --priority 2 \
    --body "List past orders for the signed-in user." --accept "Orders are newest first" >/dev/null
A issue new "Fix cart total rounding" -p acme-shop --label bug --priority 1 >/dev/null
A issue comment T-2 "Totals are off by a cent when a discount applies." -p acme-shop --author "Ada Admin" >/dev/null

A routine new "Weekly dependency check" --cron "0 9 * * 1" --title "Update dependencies" -p acme-api --labels chore >/dev/null
A routine new "Nightly flaky-test sweep" --cron "0 2 * * *" --title "Find and fix flaky tests" -p acme-shop --labels chore >/dev/null

A budget set project acme-shop 50 >/dev/null
A budget set agent builder 25 >/dev/null 2>&1 || true

# Runs: two merged, one that needed a fix round, one waiting on a question, one in review.
A run M1.2 -p acme-shop --merge >/dev/null
AKOSO_MOCK_FAIL_FIRST=1 A run M1.3 -p acme-shop --merge >/dev/null
A run M1.1 -p acme-api --merge >/dev/null
A run M1.4 -p acme-shop >/dev/null
AKOSO_MOCK_ASK=1 A run T-1 -p acme-shop >/dev/null || true
A plan 2 -p acme-shop >/dev/null || true

echo "Demo ready. Run: source $DIR/env.sh && akoso_demo ui --port 4600"
