# Submitting Desk to the Chrome Web Store

These steps are for the person who publishes Desk. They take about half an hour, plus Google's review.

## Once: the developer account

1. Go to https://chrome.google.com/webstore/devconsole and sign in with the Google account that should own Desk's listing.
2. Accept the developer agreement and pay the one-time $5 registration fee.
3. Under **Account**, set the publisher's display name ("Driftwerk") and a contact email, and verify the email.

## Build the package

```sh
npm ci
npm run extension:check
npm run extension            # builds extension/dist
cd extension/dist && zip -r ../desk-extension-$(jq -r .version ../manifest.json).zip . && cd -
```

The store zip carries no `key` in its manifest: build it without `DESK_EXTENSION_KEY` set.

## Create the item

1. In the developer dashboard, press **New item** and upload `extension/desk-extension-<version>.zip`.
2. **Store listing:**
   - Copy the name, summary, description and category from `LISTING.md`.
   - Upload `icon-128.png`, `promo-440x280.png` and the screenshots from this folder.
3. **Privacy practices:**
   - Single purpose: from `LISTING.md`.
   - Each permission's justification, the remote-code answer and the data-usage ticks: from `PERMISSIONS.md`.
   - Privacy policy URL: publish `PRIVACY.md` (for example at https://github.com/driftwerk/workforce-desk/blob/main/extension/store/PRIVACY.md) and paste its address.
4. **Distribution:**
   - Visibility: Public. Choose Unlisted while testing with a few people.
   - Regions: all.

## Tie Desk to the item (before submitting)

The dashboard shows the item's **ID** (32 letters) as soon as the item exists, and its **public key** under **Package → View public key**.

1. Put the ID in `crates/desk-chrome-host/src/lib.rs` as `STORE_ID`. Desk's host then serves that extension, and Settings → Browser's "Add Desk to Chrome" opens its listing.
2. For development builds to share the store's ID, set `DESK_EXTENSION_KEY` to the public key (the base64 between the BEGIN/END lines, on one line) when running `npm run extension`, and `DESK_DEV_EXTENSION_ID` to the same ID when building Desk.
3. Ship a Desk release with the new `STORE_ID`. Until it ships, the published extension can't reach anyone's Desk.

## Submit

Press **Submit for review**.
- The `<all_urls>` host permission and `nativeMessaging` usually mean an in-depth review, which can take a few days to a few weeks.
- If the reviewer asks how to test, say: install Desk from https://github.com/driftwerk/workforce-desk/releases, add the extension, confirm the code Desk shows, then ask an agent in Desk to open a web page.

## Once: let stable releases upload it

Each stable release (`.github/workflows/release.yml`, not the nightlies) uploads the extension to the item and submits it for review, when the store doesn't have its version yet. It needs two repository secrets; until both are set it skips, with a notice on the release run.

1. **The publisher ID.** In the developer dashboard, open **Publisher → Settings** and copy the publisher ID.
2. **A Google Cloud project with the API on.** In https://console.cloud.google.com, pick or create a project, open **APIs & Services → Library**, search for "Chrome Web Store API" and press **Enable**.
3. **The service account.** In that project, open **IAM & Admin → Service Accounts**, press **Create service account**, give it a name (for example `desk-web-store`) and press **Done**. It needs no roles. Copy its email (`…@….iam.gserviceaccount.com`).
4. **Its key.** Open the service account, then **Keys → Add key → Create new key**, choose **JSON** and press **Create**. The key file downloads; keep it only until step 6.
5. **Let it publish.** In the developer dashboard, open **Account**, add the service account's email under service accounts, and save. A publisher has one service account at most.
6. **The secrets.** In https://github.com/driftwerk/workforce-desk, open **Settings → Secrets and variables → Actions** and press **New repository secret** twice:
   - `CWS_PUBLISHER_ID`: the publisher ID from step 1.
   - `CWS_SERVICE_ACCOUNT_KEY`: the key file from step 4 on one line, as `jq -c . <the key file>` prints it (GitHub hides a secret from logs line by line, so a multi-line key garbles them).

   Then delete the downloaded key file.

A dry run of Release (Actions → Release → Run workflow, with "Build, sign and check everything, but publish nothing" ticked) checks the secrets: its "Chrome Web Store" step reads the item's status and says what it would upload, without uploading.

## Each update

Bump `version` in `extension/manifest.json`. The next stable release builds and zips it as above, uploads it and submits it for review. It leaves the store alone when the store already has that version or a newer one, and when another version still waits for review; the release run's notices say which. Without the secrets, build and zip it as above, then **Package → Upload new package** on the item, and submit.

A Web Store install never reloads itself, and Chrome updates it only to a higher version on the store. So each new `revision` in `extension/protocol/desk-helper.json` gets a higher manifest version, listed beside it in that file's `versions` (the extension's tests fail until it is), and that build is uploaded here. Until it is out, Desk Helper serves the older store copy as it is: only the commands `needs` lists above its revision fail, at once, telling the person so.

## Until the store listing exists: testing the unpacked extension

1. **Build the extension.**
   ```sh
   npm run extension
   ```
2. **Load it into Chrome.**
   - Open `chrome://extensions` and turn on **Developer mode**.
   - Press **Load unpacked** and choose `extension/dist`.
   - Copy the extension's ID from its card.
3. **Build Desk with that ID.**
   ```sh
   DESK_DEV_EXTENSION_ID=<the id> cargo build
   ```
   Then start the development app, which writes the host manifest for that ID. A release never takes a development ID.
4. **Confirm the code.**
   - Open Desk's popup in Chrome; it says "Waiting for you to confirm this Chrome in Desk".
   - In Desk, open Settings → Browser and check the code there matches the one in the popup.
   - Press **It's my Chrome**.

After that the unpacked build keeps itself up to date: when Desk Helper is built with a newer revision than the one Chrome runs (`extension/protocol/desk-helper.json`), the extension reloads itself from `extension/dist`, once per revision, and reconnects. Desk Helper logs what happened to `logs/chrome-host.log` in Desk's folder. Bump `revision` there whenever the extension gains something Desk relies on. A Web Store install never reloads itself; Chrome updates it.

The unpacked ID depends on the folder's path. To keep it fixed across checkouts, set `DESK_EXTENSION_KEY` once the store's public key is known (step 2 of "Tie Desk to the item" above).
