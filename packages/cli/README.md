# Smart Deploy CLI

> Beta release: repository discovery, Smart Analysis, deployment controls, and runtime configuration are available today.

Smart Deploy is a preview-first application deployment platform. This CLI connects a local Git checkout to your Smart Deploy account.

## Install or run

Use Node.js 20 or later.

~~~bash
npx @arm8tron/smart-deploy@beta login
~~~

## Commands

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
~~~

Run `smart-deploy COMMAND --help` for details on any command.

## Agents and CI

~~~bash
export SMART_DEPLOY_TOKEN=sd_cli_...
smart-deploy init --yes --service web --json
smart-deploy deploy --wait --json
~~~

`SMART_DEPLOY_TOKEN` replaces the browser login. `--json` prints exactly one JSON object on stdout (`{"ok":true,"data":...}` or `{"ok":false,"error":{"code","message"}}`) and sends progress to stderr. Commands never prompt without a terminal, and exit codes distinguish usage (2), auth (3), missing setup (4), platform errors (5), failed deployments (6), and `--wait` timeouts (7). Pipe secrets with `env set NAME --value-stdin` so they stay out of shell history.

Login opens a browser authorization flow and uses your existing Smart Deploy GitHub connection. The CLI never receives your GitHub OAuth token.

Init stores the selected repository, branch, and service in .smartdeploy/state.json. Saving a selection adds `/.smartdeploy/` to the checkout's root `.gitignore`, preserving existing rules; commit that ignore-file change with your project. Files already tracked by Git must be untracked separately. It does not store secrets or deployment credentials in the repository. See the full [CLI guide](https://github.com/anirudh-makuluri/smart-deploy/blob/main/docs/CLI.md) for the analyze, environment-variable, domain, deploy, log, and rollback workflow.

Unknown options and options unsupported by the selected command fail with usage exit code 2 before contacting the platform.

Install beta releases explicitly:

~~~bash
npx @arm8tron/smart-deploy@beta
~~~

See the [Smart Deploy repository](https://github.com/anirudh-makuluri/smart-deploy) for source, issues, and release status.
