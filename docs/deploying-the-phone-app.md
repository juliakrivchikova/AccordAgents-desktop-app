# Deploying the phone app

The phone does not load the PWA from the desktop app. It loads it from
`https://mobile.accordagents.com/`, which is a Cloudflare Pages site. Merging a
change and restarting the desktop therefore does **not** put that change on the
phone — until this deploy runs, the phone keeps running whatever was published
last. This caught us on 2026-08-21: the `@`-mention picker and Stop-from-phone
were merged, built and running locally, and still absent on the phone a day
later.

## What it is

| | |
| --- | --- |
| Cloudflare account | the project's account; its id is the `CLOUDFLARE_ACCOUNT_ID` repository secret |
| Pages project | `accordagents-mobile-control-staging` |
| Custom domain | `mobile.accordagents.com` |
| **Production branch** | **`staging`** — despite the project name, this is what the custom domain serves |
| Credentials | `CLOUDFLARE_API_TOKEN` in the environment; `npx wrangler whoami` confirms it |

The production branch being called `staging` is the trap here. Deploying to
`main` succeeds, prints a URL, looks entirely healthy — and changes nothing that
the phone can see, because that lands as a *preview* deployment.

## Deploying

Normally nobody runs this by hand: every beta and stable release through the
GitHub Actions `Release` workflow also builds the phone app from the released
commit, runs its tests (`npm run test:phone`, in Chrome and in WebKit, the
engine of an iPhone; a failed one stops the deploy), deploys it to the `staging`
branch, and checks that `mobile.accordagents.com` serves exactly that build (job
`Phone app`; secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`).

A stable release comes from `main`, which can be behind `beta`, so it deploys
only when that cannot take a newer phone app off the phone
(`scripts/phone-app-stable-deploy.mjs`): the release's history must have the
`ASSET_VERSION` the site serves, and the release must contain `beta`, or build
the phone app from the same sources as `beta` (`PHONE_APP_SOURCES` in that
script; the build stops when the app takes a file from outside them). Otherwise
the phone keeps its app and the run shows a warning; those changes reach the
phone with the next beta. A version alone cannot decide this: a merge can join
two phone changes under one `ASSET_VERSION`. If the site cannot be read, the job
fails and deploys nothing; re-run it.

To deploy by hand, for example a phone-only fix between releases:

```bash
npm run build:mobile                     # writes dist/mobile
npm run deploy:mobile                    # publishes it to the production branch
```

`npm run deploy:mobile` does not build. Build first, or you will publish the
previous bundle.

## Verifying, from the outside

Do not trust the deploy output. Ask the domain the phone actually uses:

```bash
curl -s https://mobile.accordagents.com/service-worker.js | cmp - dist/mobile/service-worker.js && echo same worker
```

```bash
for file in $(grep -oE 'assets/[^"]+\.(js|css)' dist/mobile/index.html); do
  curl -s https://mobile.accordagents.com/ | grep -q "$file" && curl -s "https://mobile.accordagents.com/$file" | cmp - "dist/mobile/$file" && echo "same $file"
done
```

The page has to name this build's script and styles, and the site has to serve
them: for a file it does not have it answers with a page, not with an error. The
page itself can differ: the CDN may add to it. The phone takes
a new app when the worker's file changes, and the build writes a hash of all
built files into it: its cache needs no version.

`ASSET_VERSION` in `src/mobile/service-worker.js` says which phone app that is,
and a stable release looks for the served one in its own history. Bump it in the
same commit as any change to the phone app, using only letters, digits, dots,
dashes and underscores. An update of a package the app is built with needs it
too: `package.json` is not among the compared sources, because every release
changes its version.

## Which deployment is live

```bash
npx wrangler pages deployment list --project-name accordagents-mobile-control-staging
```

The `Environment` column says `Production` for the deployments the custom domain
serves. If the newest row is `Preview`, the phone is not running it.
