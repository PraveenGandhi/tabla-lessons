# Drive upload, links, and publishing

This is the developer/local workflow for putting lesson PDFs and videos into Google Drive and
linking them to Firestore. It is intentionally CLI-first; a GUI for other administrators is a
later phase (see [Future admin GUI](#future-admin-gui)).

## Where the files live

| What | Local path | Live copy |
|---|---|---|
| Lesson PDF | `public/lessons/<id>/lesson.pdf` | Google Drive |
| Videos | `public/lessons/<id>/<id>-*.mp4` | Google Drive |
| Practice page images | `public/lessons/<id>/page-N.png` | Firestore `lessons/<id>/pageImages/{n}` (base64) |
| Metadata | `public/lessons/<id>/meta.json` | Firestore lesson document |
| Search/page text | `public/data/library.json` | Firestore `pages` |
| Rich practice HTML | — | Firestore `practicePages` |

Practice images are **not** Drive files. They are generated from the PDFs with
`scripts/generate-page-images.mjs`, served locally by Vite in static mode, and seeded into
Firestore for the live practice view.

## One local staging directory

Everything needed for the upload is staged in:

```
~/Downloads/tabla-lessons-drive/
  upload/                     # the only directory uploaded to Drive
    0001/
      0001.pdf
      0001-1.mp4
      0001-2.mp4
    0002/
      ...
  practice-images/<id>/       # local/Firestore practice pages; not uploaded
  metadata/<id>/meta.json     # local metadata; not uploaded
  data/library.json           # snapshot; not uploaded
  existing-links.old-account.json  # archived links from the previous Drive account
  manifest.json               # upload plan and per-lesson status
  README.md
```

Regenerate the staging tree at any time:

```bash
npm run stage:drive
# or
node scripts/stage-drive-upload.mjs
```

The stager uses hard links when possible, so it does not duplicate PDF/video/page-image data.
It reads `existing-links.json` if present and skips uploads for lessons that already have a Drive
link. Pass `--replace-existing` to stage those too.

The current staging is a **fresh-link migration**:

- 32 lessons
- 32 PDFs to upload (0001–0032)
- 24 videos to upload (lessons 0001–0024 that have clips; 0018 and 0021–0023 have none)
- 50 practice page images (local/Firestore only)
- old 0027–0029 links archived; every lesson will receive a fresh link

## Changing the Drive account

rclone's OAuth token is bound to the Google account authorized in the browser. Changing the Google
account used by the app or Drive web UI does **not** change rclone.

To move the remote to the new account:

```bash
rclone config reconnect gdrive:
# choose the new Google account in the browser
rclone lsd gdrive:
rclone about gdrive:
```

Verify the new account's root folders/quota before uploading. Do not upload while rclone still
shows the old account.

For this migration the old `existing-links.json` was renamed to
`existing-links.old-account.json`, so the staging script no longer preserves those old links.

## rclone

Installed locally at `~/.local/bin/rclone` (v1.76.0). Remote name: `gdrive`, scope: full `drive`.

```bash
rclone about gdrive:
rclone lsd gdrive:
```

The remote was authenticated during setup, but after changing the Google Drive account it must be
reconnected and verified as described above.

The shared rclone client can also be rate-limited independently of the account. If Drive API calls
return `403 quota exceeded`, stop and switch to your own OAuth client before uploading.

The current remote uses rclone's shared OAuth client, which rclone warns is being retired during
2026. Create your own desktop OAuth client before this becomes critical:

1. Google Cloud Console → enable **Google Drive API**.
2. OAuth consent screen → add your teacher account as a test user.
3. Credentials → Create OAuth client → **Desktop app**.
4. Update the remote:

```bash
rclone config update gdrive client_id=<id> client_secret=<secret>
rclone config reconnect gdrive:
```

Never commit `~/.config/rclone/rclone.conf` or OAuth secrets.

After reconnecting with your own client, verify the account roots/quota again. A reconnect can
silently authorize the previously signed-in browser account if the account chooser is not used.

## Upload

```bash
rclone mkdir "gdrive:Tabla Lessons"
rclone copy ~/Downloads/tabla-lessons-drive/upload "gdrive:Tabla Lessons" \
  --progress --transfers 4 --checkers 8
```

This creates one folder per lesson:

```
Tabla Lessons/0001/0001.pdf
Tabla Lessons/0001/0001-1.mp4
Tabla Lessons/0002/0002.pdf
...
```

Share each **lesson folder** with the students who should access that lesson. Do **not** share the
parent `Tabla Lessons` folder, and do not create “anyone with the link” shares.

## File IDs and links

After upload:

```bash
rclone lsjson "gdrive:Tabla Lessons" --recursive > ~/Downloads/tabla-lessons-drive/drive-files.json
```

rclone exposes the Drive file ID for each object. Construct links as:

- PDF / video: `https://drive.google.com/file/d/<FILE_ID>/view`
- The app converts this to `drive.google.com/file/d/<FILE_ID>/preview` for embedding.
- Videos become `{ title, src, kind: "drive" }`.

Do **not** use `rclone link`; it can create a broad “anyone with the link” share. Use the file ID and
manage access manually.

## Upload and publish completed

The fresh-link migration was uploaded to the new Drive account after verifying an empty root:

- 32 lesson folders
- 56 files: 32 PDFs + 24 videos
- remote: `gdrive:Tabla Lessons`

Fresh links were mapped and written to:

- `drive-links.json` in the repo (gitignored)
- `~/Downloads/tabla-lessons-drive/drive-links.json`

The publish script is `scripts/publish-drive-links.mjs`. It:

1. reads `rclone lsjson` output;
2. constructs PDF/video links from Drive IDs;
3. patches only `driveUrl`, `videos` (when local videos exist), and `updatedAt`;
4. never touches `practicePages`, `pages`, `published`, metadata, or access fields.

The run updated all 32 lesson documents in Firestore:

- no link mismatches;
- 20 lessons have fresh video links (24 videos total);
- `published` stayed set on all 32;
- `practicePages` was not modified.

The 2026-12-07 video import added 18 clips for lessons 0006–0024. `0008-2.mp4` and
`0009-2.mp4` are identical content but are intentionally uploaded separately to lesson 8 and
lesson 9. Lessons 0018, 0021, 0022, and 0023 have no clips yet.

For video-only refreshes, use the Firebase Admin path:

```bash
rclone lsjson "gdrive:Tabla Lessons" --recursive --files-only --fast-list \
  > ~/Downloads/tabla-lessons-drive/drive-files.json
node scripts/publish-drive-videos.mjs \
  ~/Downloads/tabla-lessons-drive/drive-files.json --apply
```

The old account links are archived in `existing-links.old-account.json`. No old link is preserved.

Use a service-account key for future repeatable Firestore writes. This one-off migration used the
existing Firebase CLI session. The rclone upload used rclone’s shared OAuth client because it was
still working; switch to your own client before relying on this long-term.

Manual Drive sharing is still required: share each **lesson folder** with the right students.

## Access-control reality

Firestore `access.maxLesson` hides lessons in the app but does not grant or revoke Drive access.
Actual file access is the Google Drive share on each lesson folder. When reducing a student's limit
or suspending them, remove the corresponding Drive shares.

## Future admin GUI

Before onboarding other administrators or many students, build a GUI that covers the whole workflow:

- Upload/replace PDFs and videos from the admin page.
- Create one Drive folder per lesson and show its file links.
- Share/revoke a lesson folder with a student or a Google Group from the UI.
- Approve/register students, set `maxLesson`, suspend/revoke in one action.
- Show a per-student access matrix and an audit log of shares/revokes.
- Surface upload progress, duplicate detection, and missing Drive links.

Implementation recommendation:

- Keep Drive permissions server-side using a small backend (Cloud Functions/Cloud Run) with the
  Drive API; never ship an OAuth refresh token or service-account key to the browser.
- Use the Drive API `permissions.create` / `permissions.delete` with `type: user`, `role: reader`
  on the lesson folder. Use Google Groups per lesson for large cohorts.
- For a personal Gmail account, use a Desktop OAuth client with a server-held refresh token. For a
  Google Workspace domain, a service account with domain-wide delegation or a Shared Drive is
  cleaner.
- If app-level access control becomes more important than Drive, consider Firebase Storage with
  short-lived signed URLs instead of Drive sharing.

**Reminder for later:** revisit this GUI plan before inviting other administrators. The current
CLI/manual-share workflow is deliberate and adequate for the teacher-only phase.
