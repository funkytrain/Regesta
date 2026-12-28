# Regesta

Self-hosted archival cataloguing for a genealogical document collection.
It describes your documents with archival rigour and finds them again by
person, place or date — without ever touching the files themselves.

It is built for the point where a genealogy outgrows its folders: a few
thousand scanned certificates that you can no longer find by browsing, and
that a family tree program was never meant to catalogue.

> **Documentation:** [user manual](docs/manual.md) ·
> [writing an archive profile](profiles/README.md) ·
> [manual en español](docs/manual.es.md)

## Three rules it does not break

1. **Your original documents are never touched.** They are mounted
   read-only. This is not a promise from the code: the container receives
   the folder with Docker's `:ro` flag, and the operating system refuses any
   write, bug or no bug.
2. **Gramps is read, never modified.** Regesta copies your tree's
   `sqlite.db` into its own data folder and queries the copy, so Gramps can
   be open at the same time and nothing here can corrupt it.
3. **Your cataloguing work is exportable.** Everything you describe dumps to
   CSV and plain text, readable with a spreadsheet or a text editor, without
   this application. If in ten years it no longer starts, the work survives.

## What it looks like

**Home.** What the archive holds at a glance: documents, years covered,
records still to review and duplicate groups, broken down by record type and
by format. It also shows whether folder watching is active.

![The home screen, showing what the archive holds](docs/screenshots/home.png)

**Classification scheme.** The ISAD(G) tree — fonds, sections, series — seeded
from your folders but editable from there on. Each node shows how many
documents hang from it, and you can create fonds and units without leaving
the page.

![The classification scheme, with fonds and sections and their document counts](docs/screenshots/scheme.png)

**Viewer.** Read the document and describe it side by side. For images, the
adjustments panel (contrast, brightness, sepia, sharpen, threshold, negative,
rotation) changes only what you see: the original file is never touched. The
record beside it shows what is known about the document, and **Edit** turns it
into the cataloguing form.

![The document viewer with the image adjustments panel open](docs/screenshots/viewer.png)

**Review.** The indexer reads each file name as a catalogue record, with a
reliability figure. Here you accept it, correct it or mark it as not a record,
one keypress each. «See what was reviewed recently» lets you undo any
decision, or a whole batch accepted at once.

![The review screen: a suggested record read from the file name](docs/screenshots/review.png)

**People.** Identifies in your Gramps tree whoever a document is about. Each
candidate comes with a certainty and the reason for it — for instance, that of
two namesakes only one has an event in that year — and what you link can be
changed later.

![Matching a document's person against the Gramps tree](docs/screenshots/people.png)

**What is missing.** Turns the tree into a work plan: the baptisms, marriages
and burials recorded in Gramps for which you hold no document yet, with a
button to search for each one, grouped by place and downloadable as CSV to take
with you. Facts from the last 25 years are left out, because archives apply
closure periods.

![Facts in the tree that have no document backing them up](docs/screenshots/missing.png)

**Map.** Starts from a person, a document or a place and draws what is around
it: which documents name them, who else is in those, and where. It looks for
the people of your tree inside the texts, so the godfather nobody indexed shows
up too, and points out what may be worth a look, such as two people who keep
appearing together with no kinship between them in the tree. What you linked and
what was deduced are never mixed, and every deduction says why. It also looks
for the chain of documents that ties one person to another. A crowded map is
summed up, with the rest listed below it, or drawn whole on request.

![The map around one person: their documents, who else is in them and where](docs/screenshots/map.png)

**Duplicates.** Groups of files with identical content, found by hash, with
where each copy lives, so you can decide which to keep. Regesta never deletes
anything by itself.

![Groups of files with identical content](docs/screenshots/duplicates.png)

> Everything in the screenshots is invented: they show the archive that
> `npm run demo` makes, with one more duplicate and a made-up Gramps tree.

## What it does

**Indexes what you already have.** Point it at a folder and it walks it
read-only: hashes, thumbnails, duplicate detection, full-text search inside
PDFs, Word files, saved web pages and transcriptions. It moves nothing and renames
nothing.

**Reads your file names as catalogue records.** If your files are named to a
convention — `BAPTISM MARY SMITH 1750.jpg` — the record type, the person and
the year are already there. Regesta reads them and offers a pre-filled
record, so cataloguing becomes reviewing rather than typing. The vocabulary
lives in a [profile](profiles/README.md); `npm run detect-profile` works out
a first draft from your own files.

**Describes to ISAD(G).** An editable classification scheme (fonds, series,
items), provenance with reference codes and consultation dates, and a
description form you fill in while looking at the document.

**Marks the entry inside the folio.** A page of a parish register holds five
or six entries. Draw a box around the one you want and it stays marked, with
its own date, place, abstract and transcription.

**Records who appears, and how sure you are.** Each person in an entry gets a
role (subject, godmother, witness) and a certainty (certain, probable,
uncertain), shown differently on screen — so a hypothesis never reads like a
fact.

**Keeps names in order.** The same parish spelled three ways becomes one in the
Places screen, and typing an old spelling leads to it. People who are not in your
tree can be renamed, merged, or turned into someone who is.

**Shows what Gramps knows, beside the document.** Identifiers, events, marriages,
who else took part, the citations already recorded.

**Tells you what is missing.** It crosses the facts in your tree with the
documents you hold and lists the events with no record backing them up: your
archive becomes a work plan for the next visit.

**Helps you read the hard ones.** Contrast, brightness, sharpening, negative,
and an adaptive threshold (Sauvola) that works on archive photographs where
half the page is in shadow and no single cut serves the whole folio.

**Follows your folders as they change.** It watches the archive while it runs
and picks up what you add within seconds; a full sweep every few hours catches
the rest. Rename a file or move it between folders and it is recognised by its
contents, keeping everything you wrote. The folder can be changed from the home
screen, and the catalogue is backed up every day.

**Catalogues many at once.** Tick several documents in the grid, from the
mouse or the keyboard, and set their place in the scheme, provenance, date and
the rest in one go. Tags are your own marks, and the search combines them with
its other filters and looks inside the text of the documents as well as their
names.

**Shows what you hold.** TIFFs open in the viewer, and a PDF of hundreds of
pages draws only the pages near the one you are on. Marriages appear on the
card of each spouse beside the document.

**Speaks English and Spanish.** It follows your browser, or the language you
pick on the home screen. Another one is a file beside
[src/web/lang/es.js](src/web/lang/es.js), named in `src/web/i18n.js`.

## Getting started

Needs Node 22 or newer, or Docker.

**Want to see it working first?** From a clone, `npm install` and then `npm run demo`
(`-- --lang es` or `-- --lang en`; it follows your system by default). It builds a
small archive of invented documents under `data/demo/`, with its own database and
on its own port (8081), and never touches yours. It has a family followed from
marriage to burial, a small made-up Gramps tree, a duplicate, records waiting to be reviewed and a few fully
described documents.

```bash
git clone https://github.com/funkytrain/Regesta.git
cd regesta
npm install

# Work out a profile from your own file names (optional but recommended)
npm run detect-profile -- --root "/path/to/your/archive"

# Index. Nothing is moved, renamed or deleted.
npm run index -- --root "/path/to/your/archive"

# The text inside PDFs, Word files and web pages is read in the background
# from here on, so that it can be searched.
npm run dev      # http://localhost:8080
```

With Docker, edit the three paths in `docker-compose.yml` and start:

```bash
docker compose up -d
```

By default, this pulls the pre-built multi-arch image (`linux/amd64` and `linux/arm64`) from the GitHub Container Registry (`ghcr.io/funkytrain/regesta:latest`), which is the last [version](https://github.com/funkytrain/Regesta/tags) released. To stay on one, give its number instead of `latest`, as in `regesta:0.5.0`. To update:

```bash
docker compose pull
docker compose up -d
```

Or without Docker Compose, using `docker run` directly (add `-v /path/to/your/gramps/tree:/gramps:ro` if using Gramps):

```bash
docker run -d \
  --name regesta \
  --restart unless-stopped \
  --user 1000:1000 \
  -p 8080:8080 \
  -e TZ=Europe/Madrid \
  -e REGESTA_PROFILE=es-parish \
  -v /path/to/your/archive:/documents:ro \
  -v ./data:/data \
  ghcr.io/funkytrain/regesta:latest
```

### Building locally instead of pulling

If you prefer building the image locally on your own server, `docker-compose.yml` already carries `build: .`, so just run:

```bash
docker compose build
docker compose up -d
```

On a Synology NAS, building with BuildKit can fail with
`failed to receive status: rpc error: code = Canceled desc = context canceled`.
DSM ships an older builder; build with the classic builder instead:

```bash
sudo DOCKER_BUILDKIT=0 docker build -t ghcr.io/funkytrain/regesta:latest .
sudo docker compose up -d --no-build --force-recreate
```

Use the same commands after updating the code: restarting the container alone
keeps running the old image.

## The archive profile

The parser knows how to split a file name into fields, find the year and tell
a page number from a date. What it cannot know is your vocabulary: that a
baptism is written `BAUTISMO`, that `BAUUTISMO` is a typo for it, or that in
17th-century Spanish registers `PH` and `F` are the same letter.

That lives in `profiles/*.json`. Four come bundled:

| Profile | What it covers |
|---|---|
| `es-parish` | Spanish parish registers, 16th–20th c. The default, and the best tested: in daily use against an archive of ~6,500 documents |
| `en-parish` | English parish registers and civil registration. A worked example, untested against a real archive |
| `ca-parish` | Catalan parish and family registers. Likewise |
| `pt-parish` | Portuguese parish registers. Likewise |

Pick one in **Settings**, which says beforehand how many suggested records it
would read again, or with `REGESTA_PROFILE=en-parish` (what is chosen in Settings
wins), or point the variable at a file of your own. [profiles/README.md](profiles/README.md) explains how to write
one; you do not need to touch any code.

No convention at all? Everything works except the pre-filled records — you
catalogue each document by hand, which is what you would do in any other
tool anyway.

## Configuration

Everything has a working default.

| Variable | Default | What it does |
|---|---|---|
| `REGESTA_PROFILE` | `es-parish` | Archive profile when none has been chosen in Settings: id of a bundled one, or a path |
| `REGESTA_PORT` | `8080` | Port to listen on |
| `REGESTA_DB` | `data/regesta.db` | Database file |
| `REGESTA_THUMBNAILS` | `data/thumbnails` | Generated thumbnails |
| `REGESTA_WATCH` | `1` | Watch the folder; `0` disables it |
| `REGESTA_SWEEP_MIN` | `360` | Minutes between full sweeps; `0` disables them. The supplied `docker-compose.yml` sets `10`: Docker Desktop on Windows does not pass file notifications to the container, so a document copied in shows up at the next sweep (or at once with *Check for new documents*) |
| `REGESTA_POLLING` | `0` | `1` polls the disk instead of waiting for notifications. Only for network shares (SMB, NFS): on a local folder it only slows indexing down. Docker Desktop on Windows does not forward notifications either, but a shorter `REGESTA_SWEEP_MIN` costs far less than polling every 30 s |
| `REGESTA_MAX_TEXT_MB` | `300` | Largest file, in MB, whose text is read. Each one is loaded whole into memory, so a larger one is skipped rather than risk the container running out of it |
| `REGESTA_ROOTS` | — | Folders that may be indexed from the interface, separated by `:` (`;` on Windows). Unset: `/documents` and whatever was indexed before |
| `REGESTA_GRAMPS_ROOTS` | — | Folders a Gramps tree may be connected from, separated by `:` (`;` on Windows). Unset: where Gramps usually keeps its trees, `/gramps`, the folder of the tree already connected and the folders of the documents |
| `REGESTA_HOSTS` | — | Public domain names the application answers to, separated by commas. Only needed behind one, such as a reverse proxy; `*` allows any |
| `REGESTA_BACKUPS` | `7` | How many daily backups of the catalogue to keep until it is chosen in Settings, in `backups/` next to the database; `0` turns them off |
| `REGESTA_LOG` | `info` | Log level |

## How it is built

TypeScript on Node, Fastify, SQLite through Node's own `node:sqlite` — no
native modules, so the container needs no compiler. The web interface is
plain DOM with no framework: four screens and a viewer did not justify one.
Full-text search is FTS5. Thumbnails come from sharp, PDFs from PDF.js served
locally, because the application is meant to run on a home server with no
internet access.

```
src/indexer/   walks the folder, reads file names, extracts text
src/server/    API, Gramps reader, export
src/web/       interface
profiles/      archive vocabularies
tests/         invented file names shaped like real ones; tests/ui drives a real browser
```

```bash
npm test
npm run typecheck
npm run test:ui   # needs "npx playwright install chromium" the first time
npm run stats     # what the index holds, from the terminal
```

## What it deliberately does not do

**It is not a family tree.** People, families and relationships live in
[Gramps](https://gramps-project.org/), which does that well. Duplicating them
here would create two truths that drift apart. Regesta only keeps
pointers to Gramps identifiers.

**No OCR.** For Spanish *procesal* handwriting it would need training on
hundreds of pages of your own material and would still be wrong. The manual
transcription field is there and is searchable.

**One user.** No accounts, no permissions. It is designed to run on your own
network, not on the public internet.

## Contributing

Bug reports and profiles for other languages and conventions are both
welcome — a profile needs no code, just a JSON file and knowledge of your own
archive. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

MIT. See [LICENSE](LICENSE).
