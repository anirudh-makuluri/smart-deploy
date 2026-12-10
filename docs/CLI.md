# Smart Deploy CLI

The Smart Deploy CLI lets you discover services, inspect the generated build plan, configure runtime settings, and manage deployments without leaving a Git checkout.

Install or run the beta package with Node.js 20 or later:

~~~bash
npx @arm8tron/smart-deploy@beta login
~~~

## Start a project

Run these commands from a Git checkout with a GitHub `origin` remote:

~~~bash
smart-deploy init
smart-deploy login
smart-deploy service discover
smart-deploy service list
smart-deploy service select web
~~~

`init` records only the selected repository, branch, and service in `.smartdeploy/state.json`. The CLI adds `/.smartdeploy/` to the checkout's root `.gitignore` when saving a selection, preserving existing rules. Commit that ignore-file change with your project. Files already tracked by Git must be untracked separately. CLI credentials are stored separately in the user configuration directory; no credentials or environment-secret values are written into the repository.

Unknown options and options unsupported by the selected command fail with usage exit code 2 before contacting the platform. Smart Analysis accepts LF and CRLF event-stream separators, including separators split across network chunks.

## Analyze and deploy

~~~bash
smart-deploy analyze
smart-deploy domain check storefront
smart-deploy domain set https://storefront.smart-deploy.xyz
smart-deploy env set API_URL https://api.example.com
printf '%s' "$STRIPE_KEY" | smart-deploy env set STRIPE_KEY --value-stdin
smart-deploy deploy
smart-deploy status
smart-deploy logs --run RUN_ID --follow
~~~

`analyze` resolves the selected branch's latest GitHub commit, requests the same Smart Analysis used by the web application, and persists its deploy plan. `deploy` queues that persisted plan and returns a deployment run ID. Add `--wait` to stream the run's logs and exit when it finishes; follow any run later with `logs --run RUN_ID --follow`. Without `--run`, `logs` shows recent runtime logs for the selected service.

Prefer `env set NAME --value-stdin` for secrets: a value passed as an argument is visible in shell history, process listings, and agent transcripts. One trailing newline is removed from stdin.

## Agents, scripts, and CI

Every command can run without a person at the terminal.

~~~bash
export SMART_DEPLOY_TOKEN=sd_cli_...   # use a token instead of the browser login
smart-deploy init --yes --service web --json
smart-deploy analyze --json
smart-deploy deploy --wait --timeout 900 --json
~~~

- **Authentication.** `SMART_DEPLOY_TOKEN` takes precedence over the stored login. It must be a Smart Deploy CLI token (`sd_cli_...`); today you get one by running `smart-deploy login` once and copying the `token` from the CLI's `credentials.json`. `logout` never touches a token supplied this way.
- **No prompts.** `init` asks for the repository and branch only at an interactive terminal in human mode. With `--yes`, `--non-interactive`, `--json`, or no terminal, it uses the checkout's `origin` remote and current branch unless `--repo`/`--branch` are given.
- **JSON output.** With `--json`, stdout carries exactly one JSON object: `{"ok":true,"data":...}` on success, or `{"ok":false,"error":{"code":"...","message":"..."}}` on failure. Progress, streamed log lines, and the login URL go to stderr. A failed or timed-out `deploy --wait` also includes `data` with the run ID and status.
- **Waiting.** `deploy --wait` and `rollback RUN_ID --wait` poll the run every two seconds and stop after `--timeout` seconds (default 1800). A timeout does not cancel the deployment.
- **Help.** `smart-deploy COMMAND --help` (or `smart-deploy help COMMAND`) describes one command; add `--json` for a structured version.

| Exit code | `error.code` | Meaning |
|---|---|---|
| 0 | | Success |
| 1 | `error` | Unexpected failure |
| 2 | `usage` | Invalid command, arguments, or options |
| 3 | `auth` | Not logged in, or the token was rejected |
| 4 | `not_configured`, `not_found` | Run `init`, `service select`, or `analyze` first, or the requested run or record does not exist |
| 5 | `platform` | Smart Deploy returned an error or could not be reached |
| 6 | `deploy_failed` | `--wait` saw the deployment fail |
| 7 | `timeout` | `--wait` gave up; the deployment is still running |

## Repositories, domains, secrets, and rollback

~~~bash
smart-deploy repo list
smart-deploy repo use https://github.com/acme/storefront --branch main
smart-deploy env list
smart-deploy env unset API_URL
smart-deploy domain clear
smart-deploy rollback SUCCESSFUL_RUN_ID
~~~

`rollback` queues a redeploy of the commit recorded by a successful deployment run while retaining the selected service's current environment variables.

## Command reference

~~~text
smart-deploy login | logout
smart-deploy init [--repo URL] [--branch NAME] [--service NAME] [--yes]
smart-deploy repo list | show | use URL [--branch NAME]
smart-deploy service discover | list | select NAME
smart-deploy analyze
smart-deploy env list | set NAME VALUE | set NAME --value-stdin | unset NAME
smart-deploy domain check SUBDOMAIN | set URL | clear
smart-deploy deploy [--commit SHA] [--wait [--timeout SECONDS]]
smart-deploy deployment delete
smart-deploy status
smart-deploy logs [--run ID] [--follow]
smart-deploy rollback RUN_ID [--wait [--timeout SECONDS]]
smart-deploy config show

Global: --json, --help (-h)
Environment: SMART_DEPLOY_TOKEN, SMART_DEPLOY_API_URL, SMART_DEPLOY_CONFIG_DIR
~~~

The CLI does not accept GitHub OAuth credentials. Its browser-based login exchanges a short-lived device authorization for a Smart Deploy CLI token, while GitHub access stays on the Smart Deploy server. CLI tokens currently act with your full Smart Deploy account and do not expire until you run `logout`; treat a `SMART_DEPLOY_TOKEN` like a password.
