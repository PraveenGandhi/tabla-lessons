# Firebase backend — implementation notes

Status: **Variant A chosen** — Google Drive holds the PDFs and enforces file access; Firebase Auth
and Firestore handle login, approvals, roles, lesson metadata, page text, and Drive links. No
Cloud Functions, no Storage, no Blaze, no email.

## Architecture

```
GitHub Pages (static app)
        │
        ├── Firebase Auth (Google) ── identity + profile
        ├── Firestore ─────────────── users, roles, approval, maxLesson
        │                            lessons: metadata, pages[], driveUrl
        └── Google Drive ─────────── PDFs, shared manually per student
```

The admin uploads PDFs to Drive, shares them, and pastes the link into the lesson. The app embeds
`drive.google.com/file/d/<id>/preview`. Drive uses the browser's Google session, not the Firebase
token.

## Data model

```
users/{uid}
  email, displayName, photoURL
  role: "admin" | "teacher" | "student"
  status: "pending" | "active" | "suspended" | "rejected"
  access: { maxLesson: number }
  createdAt, approvedAt, approvedBy, lastSeenAt

lessons/{lessonId}              doc id "0027"
  number, title, titleHi, date
  taal[], topics[], tags[], keywords[], aka[]
  summary, notes
  published: boolean
  pageCount, pages[]            page text for search
  driveUrl                      Google Drive file link
  videos: [{ title, src, kind }]  kind = drive | youtube | url
  updatedAt, updatedBy

settings/public                optional admin contact text
```

No PDF bytes are stored in Firestore. No `pdfData` or `pdfChunks` subcollections are used.

## Access model — two systems by design

| Layer | Controls |
|---|---|
| Firestore rules | Who can log in to the library, which lesson documents they can read, roles, approvals |
| Google Drive sharing | Who can open the PDF itself |

Consequences:

- `maxLesson` hides lessons in the app and prevents students from obtaining the Drive link through
  the app.
- It does **not** revoke a Drive share. Lowering a limit or suspending a user requires manual
  unsharing.
- Use one folder per lesson (or one file per lesson) and restricted sharing. A parent folder shared
  with a student exposes every lesson inside it.
- Use the same Google account for Firebase and Drive. The preview iframe follows the browser's
  Google session; “Open in Drive” lets the user choose the account.
- An authorized student can copy/forward the Drive link. Drive sharing, not the app, decides who can
  open it.

## Rules (deployed file: `firebase/firestore.rules`)

- `users`: self-read; self-create only as pending student with `maxLesson: 0`; students may update
  only `displayName`, `photoURL`, `lastSeenAt`; admin manages the rest.
- `lessons`: staff read everything; students read only `published == true && number <= maxLesson`.
  Staff write; delete is a separate permission.
- The composite index (`published ASC, number ASC`) is in `firebase/firestore.indexes.json`.
- No rules exist for PDFs because the files are outside Firebase.

Student query:

```js
query(
  collection(db, 'lessons'),
  where('published', '==', true),
  where('number', '<=', profile.access.maxLesson),
  orderBy('number'),
)
```

## Search

- Static import: `pdftotext` per page.
- New lessons: the admin may upload the PDF in `#/manage` **only for text extraction**; it is read
  with pdf.js and discarded. The Drive file remains the source.
- The seed script copies page text from `public/data/library.json`.
- Search results show the page where text was found, but Drive previews open at the start. Page
  jumps remain available only in static/LAN mode.

## Admin workflow

People (`#/admin`):

1. Approve a pending student.
2. Set `maxLesson`.
3. Suspend/reactivate or change roles.

Lessons (`#/manage`):

1. Upload the PDF to Drive.
2. Share it (folder/file) with the right students.
3. Paste the Drive link into the lesson; optionally upload the PDF once for search text.
4. Publish.

When lowering access or suspending a student, unshare the Drive items manually.

## Seed the initial 31 lessons

```bash
npm run import -- ~/Downloads/tabla/*.pdf
npm run index
cp drive-links.example.json drive-links.json   # fill the 31 Drive links
GOOGLE_APPLICATION_CREDENTIALS=/path/key.json \
  node scripts/seed-firestore.mjs --project=<id> --admin=you@example.com
```

The seed writes metadata, page text, and Drive links. It deletes leftovers from the earlier
Firestore-PDF design (`pdfData`, `pdfChunks`) if present.

## What was tested

Against the emulator, then the production build:

- Pending Google sign-up → gate; admin approval with `maxLesson = 27`.
- Student query returns only lesson 27; lesson 28 is not readable.
- Lesson page renders a Drive preview iframe from `driveUrl`; no Firestore PDF exists.
- Search finds page text and opens the lesson; no page deep link in Drive mode.
- Admin creates/edits a lesson with a Drive URL and optional text-extraction PDF; no PDF bytes are
  written to Firestore.
- Admin deletes a lesson document.
- Static mode still renders PDFs with the pdf.js reader and page jumps.
- Firebase build strips `dist/lessons` and `dist/data`.

## Limits

- Drive iframe account mismatch is possible with multiple Google accounts.
- Drive page-level links are unreliable; search page jumps are lost in Firebase mode.
- Manual sharing must be kept in sync with `maxLesson`; there is no automatic revocation.
- The static source PDFs are kept local by default and excluded from git, so a public code-only
  repo does not expose them. If you commit them, keep the repository private.
- No email, no Blaze, no functions. Those are intentional.
