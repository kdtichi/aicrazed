# Setting up the login-protected admin page

The admin page lives at **https://aicrazed.com/admin/**. You sign in with a username and
password (and optionally a 6-digit code from an authenticator app), edit brands, add new
brands, and see visitor counts. **Publish** commits the change to GitHub, and Netlify
rebuilds the site by itself, so the live site updates a minute or two later.

Nothing works until you complete the steps below. The page shows "The admin is not set up
yet" until then. I could not do these steps for you: they need your GitHub and Netlify
accounts.

## 1. Make a GitHub token (so the admin page can save changes)

1. GitHub → your profile → **Settings → Developer settings → Personal access tokens →
   Fine-grained tokens → Generate new token**.
2. **Repository access:** "Only select repositories" → `kdtichi/aicrazed`.
3. **Permissions → Repository permissions → Contents: Read and write.** Nothing else.
4. Set an expiry (for example 1 year) and put a reminder in your calendar to renew it.
5. Copy the token (it starts with `github_pat_`). You only see it once.

## 2. Make your login details

In Terminal, in the project folder:

```bash
python3 tools/make_admin_secrets.py
```

It asks for a username and a password (at least 12 characters; use a long passphrase and a
password manager), and whether to add a 6-digit authenticator code (recommended; scan the
`otpauth://` link or paste the secret into your authenticator app). It prints two lines:
`ADMIN_USERS=...` and `SESSION_SECRET=...`. Your password itself is never printed or stored,
only a scrambled version.

## 3. Add four variables in Netlify

Netlify → your site → **Site configuration → Environment variables → Add a variable**.
Mark the first three as **secret** values.

| Name | Value |
|------|-------|
| `ADMIN_USERS` | the line printed in step 2 |
| `SESSION_SECRET` | the line printed in step 2 |
| `GITHUB_TOKEN` | the token from step 1 |
| `GITHUB_REPO` | `kdtichi/aicrazed` |

Optional: `GITHUB_BRANCH` (defaults to `main`).

## 4. Deploy

Commit and push this code to `main` (Netlify deploys automatically). In the Netlify deploy
log you should see `npm install` run, then "Data check passed", then "Built … pages". If the
data check fails, the deploy is stopped on purpose and the log says which brand is wrong.

## 5. Check it works

1. Open `/admin/`, sign in.
2. Brands tab: change something harmless, press **Publish**, confirm. Watch the next
   Netlify deploy start. When it finishes, the change is live.
3. Visitors tab: the **Live** panel at the top shows page views for the last 5 and 30 minutes, a per-minute chart and the pages being read right now. It refreshes by itself every 15 seconds while the tab is open. Below it, **History** has the daily numbers. Counts appear after real visits (not your own, if you tick "Do not count my
   own visits" on that tab).

## Things to know

- **Each Publish is one GitHub commit and one Netlify build.** Batch several edits into one
  Publish when you can.
- **Two people at once:** if someone else published after you opened the page, Publish
  stops and asks you to reload, so nobody overwrites anyone's work.
- **Lock-out:** 5 wrong passwords lock that username for 15 minutes.
- **Sign everyone out (for example if a device is lost):** change `SESSION_SECRET` in Netlify
  and redeploy. To change a password, rerun step 2 and replace `ADMIN_USERS`.
- **If the GitHub token leaks,** delete it on GitHub at once and make a new one.
- **The local panel (`start-admin.command`) still works** as a backup that edits the same
  `data/brands.json` on your own computer.

## What the visitor counter does and does not do

It counts page views and approximate unique visitors per day (plus anonymous per-minute page counts, deleted after about an hour, for the Live panel), with the page, the referring
site, the country and the device type. It stores no cookies and no IP addresses, and skips
anyone sending Do Not Track or Global Privacy Control. It is **approximate**: ad blockers
and people who disable scripts are missed, search-engine bots mostly do not run it, and
very bursty traffic can slightly undercount. Use it to see trends, not exact numbers. The
Privacy Policy and FAQ were updated to describe it; keep them accurate if you change it.

## Not tested on real Netlify

The server code is tested with automated tests and with fake GitHub and storage, and the page
was tried in a browser against that. It has **not** been run on live Netlify, which needs your
variables. First-deploy surprises are possible (for example if your Netlify plan does not
include Blobs storage, the Visitors tab will show an error while Brands editing keeps
working). If anything fails, the Netlify **Functions** log shows the reason.
