# Tallyroam

An expense splitter for trips and households. It is a static site with no build step. On its own it keeps data in one browser; connected to Firebase, people sign in with Google and share groups across devices.

## Publish on GitHub Pages

1. Create a repository and put these files at its root.
2. Open **Settings > Pages**, choose **Deploy from a branch**, then `main` and `/ (root)`.
3. The site appears at `https://<username>.github.io/<repository>/`. Name the repository `<username>.github.io` to have it at the root address.

On a free GitHub plan, Pages needs a public repository. That exposes the code only: your expenses are never in the repository.

## Run it locally

`python3 -m http.server` in this folder, then open http://localhost:8000. Opening `index.html` as a file won't work, because browsers block JavaScript modules there. `npm test` runs the tests (Node 20 or later, nothing to install).

## Turn on sign-in and sharing

1. In the [Firebase console](https://console.firebase.google.com), create a project. Google Analytics isn't needed.
2. Open **Security > Authentication**, start it, and under **Sign-in method** enable **Google**.
3. In Authentication's **Settings > Authorized domains**, add `<username>.github.io`.
4. Open **Databases & Storage > Firestore**, create a database in **production mode**, and choose a location near you. It can't be changed later.
5. In Firestore's **Rules** tab, replace everything with the contents of `firestore.rules` and publish.
6. On the project overview, add a **Web** app and copy its `firebaseConfig` values into `js/config.js`.

Those settings are not a password and are meant to be public. `firestore.rules` is what protects the data, so never skip step 5.

## Where the data lives

Without Firebase, everything is in the browser's `localStorage` under `tallyroam.v1`. Clearing site data erases it, so download backups from Settings.

With Firebase, groups are readable only by the people who joined them, and expenses outside a group only by their author. Anyone with a Google account can sign in, but sees nothing until invited. The project's owner can read everything in the Firebase console. The site keeps working offline and uploads changes later.

## Code

| File | Job |
| --- | --- |
| `js/money.js` | Parsing, formatting and dividing amounts, always in whole cents |
| `js/model.js` | Splits, balances, debt simplification, repeats, conversion, backup checks |
| `js/store.js` | Data kept in one browser |
| `js/cloud.js` | Sign-in, synced groups and invites |
| `js/config.js` | Your Firebase settings |
| `firestore.rules` | Who may read and change what |
| `js/app.js` | Screens, forms and events |
| `js/ui.js` | Escaped HTML templates, icons, categories |
| `js/sample.js` | Sample data |
| `sw.js` | Lets the site open offline after the first visit |
