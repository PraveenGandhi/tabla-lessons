# Tabla Lessons

A searchable library for tabla lessons: Google Drive PDFs, short videos, lesson metadata, and a
shared student view.

Two modes share the same UI:

| Mode | Content | Login | Use |
|---|---|---|---|
| **Static** | local PDFs + `library.json` | none | LAN, offline, personal |
| **Firebase** | Google Drive previews + Firestore metadata | Google | shared, role-based, GitHub Pages |

In Firebase mode, **Google Drive is the file store and the real file access control**. Firestore
holds users, approvals, lesson metadata, page text, and Drive links.

## Static quick start

```bash
npm install
npm run import -- ~/Downloads/"0030 - Tabla Lesson #30.pdf"
npm run dev          # http://localhost:5173, also on the LAN
```

Requirements: Node 24+ and `pdftotext` from poppler (`sudo pacman -S poppler`).

Static mode is used whenever `public/config/firebase.json` is absent. It keeps the in-app pdf.js
reader and page-level search jumps. Remove or rename that config file to return to static/LAN mode.

The PDFs in `public/lessons/` are kept **local only** by default: `.gitignore` excludes them (and the
generated `public/data/`) from git. Keep a copy outside the repo or in Drive.

## Adding lessons to the static library

Use a numeric source convention:

```
0001.pdf
0001-1.mp4
0001-2.mp4
0002.pdf
0002-1.mp4
```

The importer attaches videos by the **leading four-digit number only**, so `0001-2.mp4` belongs to
lesson 1 and `0002-1.mp4` belongs to lesson 2. Titles and metadata live in `meta.json`; filenames
stay numeric.

```bash
npm run import -- ~/Downloads/lessons/*.pdf
```

After importing, `node scripts/enrich-meta.mjs` can fill missing `taal`, `topics`, and `summary`
from the PDF text without overwriting existing metadata.

- reads the lesson number from `0027 - …pdf`, `Lesson #27.pdf`, or `27.pdf`
- copies the PDF to `public/lessons/0027/lesson.pdf`
- copies sibling videos whose name starts with the same number
- creates `meta.json`
- extracts page text and rebuilds `public/data/library.json`

Fill in `public/lessons/<id>/meta.json`:

| Field | Example |
|---|---|
| `title` / `titleHi` | `Taal Kehrwa — theka, variations, uthan` / `ताल केहरवा` |
| `date` | `2023-05-25` |
| `taal` | `["Kehrwa"]` |
| `topics` | `["Theka","Variation","Uthan","Tihai"]` |
| `tags` | `["8 matra","beginner"]` |
| `keywords` / `aka` | alternate spellings for search |
| `summary`, `notes` | one-line summary and practice notes |
| `driveUrl` | Drive link, used by the seed script (optional) |
| `videos` | `[{"title":"…","file":"clip.mp4"}]` or `[{"title":"…","url":"https://youtu.be/…"}]` |

## Search

At build time each static PDF page is extracted with `pdftotext`; in Firebase mode the admin can
provide a PDF for text extraction (it is read once and discarded). Search runs in the browser.

- Devanagari matras, nukta and virama are stripped on both sides, so `केहरवा`, `कहरवा` and
  `केहरव` match the same text.
- Devanagari digits are treated as ASCII; Latin accents are folded.
- Matching is substring-based, not fuzzy. Add spelling variants to `aka`/`keywords`.
- Results show page snippets. In static mode a result opens the exact page; in Firebase mode it
  opens the Drive preview at the start (Drive page deep links are not reliable).
- The sidebar follows full-text search.

## Firebase mode

### Roles

| Action | Admin | Teacher | Student |
|---|---|---|---|
| Read lessons | all | all | `number <= access.maxLesson` |
| Link/edit/publish/delete lessons | yes | yes | no |
| See pending registrations | yes | no | no |
| Approve/suspend users, change roles | yes | no | no |
| Set a student's lesson limit | yes | no | no |

New Google accounts register as `student` / `pending` with `maxLesson: 0`. The admin approves in
`#/admin` and sets the highest lesson number. No email is sent; the pending count is in the admin
page and the student sees a waiting screen.

### Drive is the file layer

- The PDF stays in **your Google Drive**. Upload it there first.
- Share the file, or a **folder per lesson**, with the student's Google address. Do not share a
  parent folder that contains every lesson.
- Paste the Drive file link into the lesson in `#/manage`.
- Firestore stores the link, metadata, and page text; the app embeds
  `drive.google.com/file/d/<id>/preview`.

- **`maxLesson` hides the lesson in the app, but it does not grant or revoke Drive access.**
  When lowering a limit or suspending a student, unshare the Drive items manually.

The local rclone staging, upload, link generation, and Firestore publish plan are in
[`docs/drive-upload.md`](docs/drive-upload.md).

Use one folder per lesson. Then “grant lesson 12” means sharing folder 12; “revoke” means removing
that share. Google Groups per lesson can reduce the clicking.

The Firebase Admin account and the Drive folder owner may be **different Google accounts**.
Drive ADC/OAuth belongs to the account that owns the lesson folders; the service-account key
belongs to the Firebase project.

Use the **same Google account for Firebase login and Drive sharing** for each student. The Drive
iframe uses the browser's Google session, not the Firebase token. If the browser has several
Google accounts, the preview may show the wrong one; “Open in Drive” lets the student choose.

### How files and metadata are protected

- Firestore rules gate user roles, approval, lesson metadata, page text, and Drive links.
- Drive sharing is the real gate for the PDF itself. A student above `maxLesson` cannot get the
  link from the app, but if they already have a Drive share, they still have the file until the
  admin unshares it.
- There are two access systems by design: Firestore `maxLesson` and Drive sharing. Keep them in
  sync.
- Authorized users can save or forward a Drive link; this is not DRM.

### Admin UI

- `#/admin` — approve students, set `maxLesson`, suspend/reactivate, change roles.
- `#/manage` — edit metadata, paste the Drive link, add Drive/YouTube video links, publish,
  delete. An optional PDF can be uploaded **only to extract page text**; it is not stored.
- `pageCount`/search text come from the local static PDFs during seeding, or from that optional
  upload for a new lesson.

### Local emulator

```bash
cp public/config/firebase.example.json public/config/firebase.json
npm run emulators     # Auth 9099, Firestore 8080, UI 4000
npm run dev           # app on 5173
```

Sign in once with a fake Google account, then seed metadata and Drive links:

```bash
cp drive-links.example.json drive-links.json
# fill in the 31 Drive links (or leave blank and use #/manage)
FIRESTORE_EMULATOR_HOST=localhost:8080 \
FIREBASE_AUTH_EMULATOR_HOST=localhost:9099 \
node scripts/seed-firestore.mjs --project=demo-tabla-lessons --admin=you@example.com
```

`drive-links.json` maps lesson ids to Drive links:

```json
{
  "0027": "https://drive.google.com/file/d/FILE_ID/view",
  "0028": "https://drive.google.com/file/d/FILE_ID/view"
}
```

The seed script writes metadata, page text, and links; it does **not** upload PDFs. The admin UI
sets the links for new lessons.

Rules compile check:

```bash
npm run rules:check
```

### Production Firebase

1. Create a Firebase project and a Web app.
2. **Authentication → Sign-in method → Google:** enable.
3. **Authentication → Settings → Authorized domains:** add `localhost`, `127.0.0.1`, and
   `<user>.github.io`.
4. Create Firestore in production mode.
5. Copy the web config into `public/config/firebase.json` and **remove `useEmulators`**.
6. Deploy rules and indexes:

```bash
npx firebase-tools deploy --only firestore:rules,firestore:indexes --project <project-id>
```

7. Sign in once, then promote yourself in the Firebase console:
   `users/{uid}` → `role: "admin"`, `status: "active"`, `access.maxLesson: 1000`.
8. Import all PDFs locally, fill `drive-links.json`, then seed:

```bash
npm run import -- ~/Downloads/tabla/*.pdf
npm run index
GOOGLE_APPLICATION_CREDENTIALS=/path/service-account.json \
node scripts/seed-firestore.mjs --project=<project-id> --admin=you@example.com
```

The service-account key stays outside the repo.

### GitHub Pages

The workflow `.github/workflows/pages.yml` requires a repository secret named
`FIREBASE_CONFIG_JSON` containing the production web config with `useEmulators` removed. It writes
the config, builds, asserts that no static lessons were published, and deploys `dist/`.

The repo can be **code-only**: `.gitignore` excludes `public/lessons/` and `public/data/`, so a
public repo does not expose the PDFs. Keep the PDFs locally for seeding and static/LAN use.

A private repo works with GitHub Pages only on GitHub Pro/Team/Enterprise; GitHub Free requires a
public repository. In both cases the published Pages site is public. Access to lesson content is
Firebase Auth + Drive sharing, not repository visibility.

Set **Settings → Pages → Source: GitHub Actions**.

## Security model

- Firestore refuses lesson documents above `maxLesson`, unpublished lessons, and other users'
  profiles. Students cannot change their own role, status, or access.
- The PDFs are **not** in Firestore and not in the Pages build. They are in Drive, shared by the
  admin.
- The Firebase build deletes `dist/lessons` and `dist/data`. A missing config leaves them in the
  build, so CI fails when the secret is missing.
- **The static source is local by default.** `.gitignore` excludes `public/lessons/` and
  `public/data/`, so a public code-only repo does not expose the PDFs. If you remove those ignore
  lines and commit the PDFs, keep the repository private.
- Lowering `maxLesson` or suspending a user does **not** revoke Drive sharing. Unshare manually.
- Use “restricted” Drive sharing, not “anyone with the link”.

## Project layout

```
index.html                     app shell and auth gate
src/main.ts                    routes, rendering, Drive preview
src/firebase.ts                Google auth, profile bootstrap, gate
src/firestore.ts               lesson queries, users, admin data
src/admin.ts                   people and lesson managers
src/search.ts                  normalization + page-level search
src/pdf.ts                     static pdf.js reader + text extraction
src/media.ts                   Drive/YouTube link helpers
src/styles.css                 light/dark theme
firebase/firestore.rules
firebase/firestore.indexes.json
scripts/import-lesson.mjs      static import helper
scripts/build-index.mjs        static pdftotext index
scripts/seed-firestore.mjs     metadata + page text + Drive links
public/lessons/                static source + LAN content (local, gitignored)
public/config/firebase.example.json
drive-links.example.json
```

## Checks

```bash
npm run build        # index + tsc + Vite (strips static content in Firebase mode)
npm run rules:check  # Firestore rules compile in the emulator
npm run seed         # see env above
```

## Backups

Keep the original PDFs in Drive and in the local `public/lessons/` copy. Firestore holds metadata
and page text; export it with `gcloud firestore export` if you want a second copy. Keep the
service-account key out of the repo.
