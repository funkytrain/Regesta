# Regesta · user manual

Your genealogical archive, searchable and described. It runs on your own
machine and **never touches your original files**: it only reads them.

> Una versión en español de este manual está en
> [manual.es.md](manual.es.md).

---

## Contents

1. [First: the three rules](#first-the-three-rules)
2. [Home screen](#home-screen)
3. [Searching](#searching)
4. [The side browser](#the-side-browser)
5. [The document viewer](#the-document-viewer)
6. [Reading difficult handwriting](#reading-difficult-handwriting)
7. [Marking an entry inside the folio](#marking-an-entry-inside-the-folio)
8. [The classification scheme](#the-classification-scheme)
9. [Describing a document](#describing-a-document)
10. [Tags](#tags)
11. [Reviewing the suggested records](#reviewing-the-suggested-records)
12. [What is left to find](#what-is-left-to-find)
13. [Map](#map)
14. [Duplicates](#duplicates)
15. [Places and provenances](#places-and-provenances)
16. [Gramps](#gramps)
17. [Adding new documents](#adding-new-documents)
18. [Backups](#backups)
19. [Settings](#settings)
20. [Keyboard shortcuts](#keyboard-shortcuts)
21. [If something goes wrong](#if-something-goes-wrong)

---

## First: the three rules

**Your documents are not touched.** The folder is mounted read-only. This is
not a promise from the program: the operating system refuses the write.

**Gramps is read, never modified.** Regesta copies your tree and queries
the copy. Gramps can be open at the same time.

**Your work is exportable.** Everything you describe dumps to CSV and plain
text, readable without this application.

---

## Home screen

**The tour.** **Take the tour**, in Settings (and, before the first reading, in the reminder on Home), walks through the main parts pointing at
each one on the real screen: search, the screens, your folder, the scheme, the review, the
viewer, citations, people, the map and Settings. With documents indexed it goes through your own
archive; with nothing indexed it shows only what needs no documents and says that the rest
comes once a folder has been read. Arrow keys move through it, and Esc leaves it. Before
the first reading, Home reminds you to check the language of your file names in Settings.

**Trying it first.** `npm run demo` starts an archive of invented documents, with its own
database and marked as such on Home, so that you can look around before using Regesta
on your own documents.

What the archive holds: how many documents, the range of years covered, how
many records are waiting to be reviewed, how many duplicate groups there are.
The counters are buttons — clicking one takes you there.

Below, the breakdown by record type and by format, then a selection of well-catalogued
documents (**Featured documents**).

This is also where you set the indexed folder and connect Gramps.

The interface speaks English or Spanish: the one your browser asks for, or the
one you pick under **Language**, above the featured documents. What is exported
and what the command line says is always in English.

---

## Searching

The search box at the top looks in two places at once: what is known about each
document — its file name, its record, what you wrote about its entries,
transcriptions included, and the people linked to it — and the text inside it. It
always starts afresh, over the whole archive.

### What you can type

- **A name.** `Isabel Perez` finds documents whose name contains it, and also
  the spelling variants your profile knows about — searching `Isabel` finds
  the `Ysabel` ones.
- **Several words.** All of them have to be there, in any order and with others
  in between: `María García` also finds `María Antonia García`. Inside a
  document they have to be close to each other, because a whole register holds
  every name somewhere.
- **A phrase in quotes.** `"escribano de Ayora"` is searched literally, word
  for word.
- **A year.** `1750` finds what is dated that year.
- **Letters you are not sure of.** `%` stands for any letters, or none:
  `ECHE%RRIA` finds both `ECHEVERRIA` and `ECHEBARRIA`, and `OLA%ZABAL`
  both `OLAZABAL` and `OLAIZABAL`. `?` stands for exactly one:
  `GONZAL?Z` finds `GONZALEZ` but not `GONZALES`. `*` and `_` work the same as
  `%` and `?`. Under the filters, the list says which words each pattern found,
  so you also see the spellings your archive holds.
- **A word to leave out.** `GARCIA -MATRIMONIO` finds García's documents except
  marriages, whether the word is in the name, in the description or inside the
  document. It also works with a phrase: `-"ante mi"`.
- **One word or another.** `PADRON O CENSO` (also `OR` or `|`) finds documents
  with either of them. The other words are still required:
  `PADRON O CENSO 1750`.

The operators combine: `ECHE%RRIA -matrimonio` finds every spelling of the
surname, without its marriages.

### The filters

Above the list: record type, format and years, from one to another. They combine
with each other, with what you typed and with what you click in the side browser,
so you can narrow down step by step.

Each filter in use is shown under the count. Click one to take it away, or
**Clear all** to see everything again.

### The preview

Resting the pointer on a card shows what does not fit on it: the full name,
the second spouse, which series it comes from, and whether there are
identical copies in other folders. If the document turned up because of its
content, the passage where your term appears is shown.

---

## The side browser

Five ways through the same material:

- **Folders** — the real structure on your disk, the one you already know.
- **Types** — baptisms, marriages, burials, by century; and what is not a record
  (books, press clippings, photographs).
- **Places** — the parishes and towns written in the records.
- **People** — those linked to documents.
- **Tags** — your own marks.

Clicking a branch filters the list, and clicking it again lets go of it. While
you are looking at a list, branches from different tabs add up: a folder, one of
its record types, a tag. The counts are cumulative: a folder also counts what is
in its subfolders.

### Handling it

Drag the divider to widen it — archive folder names tend to be long. The `E`
key collapses and expands it, and it remembers between sessions.

---

## The document viewer

Clicking a document opens it over the page, without losing your search. There
is a viewer for each format: images (TIFF included), PDF, plain text, Word and
saved web pages.

A saved web page (`.html`, `.htm`) is shown as a still document: its scripts do
not run and nothing is fetched from the internet, so a page saved as a single
file (with SingleFile, for instance) looks best.

### Moving around

`←` and `→` step through the results. `Backspace` goes back to the previous
document you were looking at, which is how you follow a person from one
record to the next.

Your browser's **Back** button closes the document and returns to the list, and
the address of each screen can be reloaded or bookmarked.

### Searching inside the document

`F` opens the finder. It highlights every match and `Enter` steps through
them. In a PDF it works across all the pages, not just the one on screen.

The search box's operators work here too: `OLA%ZABAL` highlights both
«Olazabal» and «Olaizabal», `GONZAL?Z` takes any one letter, and `JOHN OR PETER`
either of them. Wildcards ask for the whole word: `GAR%A` does not stop at a
piece of «Garzas». A word left out (`-word`) has nothing to highlight inside a
document, so it is passed over. Without operators, the text is found as typed,
spaces included.

If you arrived from a search, the viewer opens at the first match already.

---

## Reading difficult handwriting

The **Adjust** button opens the image tools. They change only what you see —
the file on disk is never modified.

### The shortcut that solves most cases

The **Reading** button (`L`) applies greyscale, high contrast and negative in
one go. Light ink on a dark background reads better than the other way round,
and this is the combination that rescues faded ink most often.

### The controls

| Control | What it is for |
|---|---|
| Contrast | The first thing to try on faded ink |
| Brightness | For photographs taken in poor light |
| Saturation | Lower it to stop the paper colour interfering |
| Sepia | Softens the glare of a white scan |
| Sharpen | Gives definition to a thin stroke. Do not overdo it |
| Threshold | Reduces everything to black and white |

**Threshold** deserves a note. It does not apply one cut to the whole image,
which never works on an archive photograph with half the page in shadow: it
computes a cut for each area from its own lighting (the Sauvola method). Move
the slider and wait a second — it is doing real work over millions of pixels.

Rotation, mirroring and **Reset everything** are at the bottom.

---

## Marking an entry inside the folio

A page of a parish register holds five or six entries. Marking the one you
care about saves finding it again every time you open the document.

Press **Mark entry** (`M`) and draw a box around it. Its panel opens: record
type, folio, date, place, abstract, transcription and notes.

The coordinates are stored as proportions, so the box stays in place whatever
zoom you use.

### Who appears in it

Under the entry, add each person with their **role** — subject, father,
godmother, witness — and a **certainty**:

- **certain** — the document says so plainly.
- **probable** — very likely, but you are inferring.
- **uncertain** — a hypothesis worth recording.

Probable and uncertain are shown differently on screen, so that in two years
you do not read your own guess as a fact.

If the person is in your Gramps tree, pick them from the list and the link is
kept. If they are not — a godparent who will never make it into the tree —
type the name and it is stored here only.

### Places

The place field suggests the ones you have already used and matches by
normalised key, so `Ayora` and `AYORA` are one place from the start. To merge two
of them later, or correct one, see
[Places and provenances](#places-and-provenances).

---

## The classification scheme

An archival hierarchy: fonds, sections, series, items. It is seeded from your
folders, but it is yours from there on — create the fonds and series your
archive really has, describe them with the ISAD(G) fields, move them around,
and hang documents off them.

To hang documents off a unit, tick them in any list, press **Edit selected** and
choose their **Place in the scheme**. For a single one, it is also at the bottom
of its record.

A unit that came from a folder goes on receiving the new files of that folder,
even after you rename it or move it elsewhere in the scheme. When you move or
rename folders on disk, folder units you never edited in the scheme are removed
once empty; for any empty units with no description that remain, **Delete N
empty units** appears at the top to clear them in one go.

Deleting a unit never deletes documents: whatever hung off it moves up a
level.

---

## Describing a document

The record beside the document shows what is known about it. Press **Edit** to
change it and **Done** to go back to reading; describing happens while looking
at the document, so it all stays on one screen. Each field saves itself.

A **Title** is for what a name cannot stand for, such as a parish book or a
census, and takes its place on the card. **End date** is for something that
covers a period. The record type tree and the century filters go by the first
date.

If the record was read from the file name, the fields come pre-filled — you
are correcting, not typing. What you write here overrides what the indexer
deduced: the record type and date you give are the ones used by the record,
the record type tree, the filters and the sort order. Your files are not
renamed.

Not everything is a record. Under **Other documents** the type offers
*Photograph*, *Book*, *Article or magazine*, *Press clipping*, *Research paper*,
*Letter* and *Other document*. Choosing one of them takes the document out of
the review as "not a record", and its file name is no longer taken for the
people it is about. You can then clear **People**, or write who is in a
photograph, without that making it a record. To mark many at once, filter by
format or folder, select them and give them the type in **Edit documents**.

### Provenance

Where the document came from: source archive, its own reference code, the
date you consulted it, and whether it is your own photograph, a download or
an official copy. To assign it to a whole folder at once, because a folder
usually comes from a single visit: click the folder, **Select this page** after
ticking one, and **Edit selected**. The archive, the date and the rest are filled
in under [Places and provenances](#places-and-provenances).

### Citing a document

**Cite**, next to **Edit** in the record, gives the reference of the document
ready to paste into a report or into Gramps. It is built from the record as it is
at that moment: archive and classification path, reference code, folio, title and
date, the address of the provenance if it has one, and the date of the
consultation (the one in the provenance; today, if it has none).

Two formats, remembered from one time to the next:

- **Gramps** gives the source and the *volume/page* apart, with separate buttons
  to copy each, because Gramps asks for them in separate fields, and the date in
  the form Gramps reads. A span of years is left out of the date field and kept in
  the note.
- **Free text** is a footnote: where it is, what it is and when, ending with the
  consultation.

The citation is in the language of the interface. Nothing is invented: what the
record does not have is left out, and below the text it says what is missing so
you do not take a partial citation for a complete one.

---

## Tags

Free marks of your own: *reviewed*, *to cross-check*, *maternal line*,
*request a copy at the archive*. They are not an archival classification but
a way of working, which is why they live apart from the scheme. Create them
in the browser or from the viewer.

Click a tag in the browser to see its documents. To combine several, tick their
boxes: only the documents carrying **all** of them are listed.

---

## Reviewing the suggested records

The indexer reads each file name and proposes a record. Most are right, so
reviewing is mostly confirming: the document and its record side by side, and
one key decides.

In a census, what follows the record type is the **place**, not a person:
`CENSUS BRISTOL 1841 - WARD 9` proposes the place *BRISTOL - WARD 9*. A name
after the year (`CENSUS TORREMOLAR 1881 ANDREW SMITH`) is still proposed as a
person. A long title is offered neither as a place nor as people, and is left
for you to review by hand.

After the year, following a comma, the file may say where the entry is:
`BAPTISM MARY BROWN 1802, ST ANNE - KINGSFORD` proposes the place
*ST ANNE - KINGSFORD*. A register and folio cited there (`VOL 1740-1760`,
`F. 9v`) are not taken for people, and the years of a register are not the date
of the entry.

What is not a name stays out of the people: notes in brackets (`(OLD COPY)`),
forms of address (`MR`, `MRS`), words describing the document (`SIGNATURE`)
and the page (`PAGE 6`). Nor are people offered for the titles of books and
articles (`Catalogue of the Archive…`) or for your own text notes of no record
type (`CONVERSATION WITH MARY BROWN.txt`). A file from which no type, name or
place is read (`My village.jpg`, a camera number, a note with only a date)
does not enter the queue. You can describe it by hand whenever you like.

`Enter` accepts, `C` opens it for correction, `N` says it is not a record at
all, `→` skips it. After `N`, a number says what it is instead: `1` Photograph,
`2` Book, `3` Article or magazine, `4` Press clipping, `5` Research paper,
`6` Letter, `7` Other document; `Esc` takes it back. Its file name becomes its
title, unless it is one a camera or a scanner gave (`IMG_2034`), and **Undo**
takes both away again. What you skip comes back when you reach the end of the queue
and start again.

**Accept all the reliable ones at once** takes every record read with high
confidence. The doubtful ones still come through one at a time.

---

## What is left to find

The one screen that looks not at what you hold but at what is missing. It
crosses the facts in your Gramps tree with the documents linked to them and
lists the events with no record behind them.

Facts from the last 25 years are left out: archives apply closure periods and
those entries cannot be requested yet.

The list goes by place, because a visit is to one archive: open a place to see
what to look for there, and click a kind of record to list only that kind.
**Download all as CSV** saves the same list as a spreadsheet to take with you;
open a place and **Download this place as CSV** saves only that one.

---

## Map

What the documents connect. It needs the Gramps tree: it looks for the people in
it inside the names of your files, their descriptions and their text.

**Where to look** opens first, with what may deserve your attention:

- **Together, and the tree does not say why**: people who appear in the same
  documents more than once, some of them with no close kinship in the tree. A
  godfather or a witness is often family. What you classify as a research paper, a book
  or an article does not count: your own notes put people together because you did.
- **Documents that name your family and are linked to nobody.**
- **Where the tree does not place them**: someone named in a document of a place
  where the tree has nothing of theirs.

Each line is one finding: click it to see it drawn. **See in the map**, in the record
of a document, starts from that document instead.

In the map, click a person or a place to put it at the centre and see what is around
it, and a document to open it; the **◎** in the corner of a document puts that one at
the centre. Back returns. Point at a box or a line to read more about it.

Drag the background to move the map, or a box to put it elsewhere. **The wheel**,
a pinch or the buttons in the corner zoom; the percentage puts everything back. In a person's map,
whoever has no close kinship with them stands out in colour.

A solid line is something you linked; a dashed one was deduced, and a dotted one is
uncertain. Below the map, **To check** shows what each deduction rests on: say in
what role they appear and link them, or rule them out. The role comes already chosen
when it is the one **People** would give; change it if it is another. Nothing is
written to Gramps.

Not everything fits in the drawing: a person's map, for instance, takes 14 documents,
those you linked and the surest first. Below it, **Not drawn** says how many documents,
people and places were left out and, once opened, which. **To check** does have them
all, drawn or not. **Draw them all** puts them in the map, which you then drag about;
**Draw fewer** goes back to the summary.

On a phone held upright the drawing does not fit, and the same map comes as a list: what
is next to the centre and, under each, what is beyond it. Names are underlined as their
lines would be drawn: solid, dashed or dotted. Turn the phone on its side to see the
drawing, or press **See the drawing**: it opens around the centre, and you drag it to see
the rest. **See the list** goes back.

**What ties … to…?**, under a person's map, looks for the shortest chain of documents
from that person to another: somebody who is in both the first and the second, and so
on. It shows up to three ways, each through different documents.

A name is only proposed when something backs it: it is a whole name that nobody else
in the tree bears and the dates allow, or a close relative is named beside it. One
shorter than names usually are in your tree is anybody's, and is left out. Among several namesakes,
nobody is proposed. A document that names more than 12 people is shown, but connects
nobody: being together in a pedigree or a census proves nothing.

---

## Duplicates

Groups of files with identical content, found by hash. Typically the same
document downloaded twice into different research folders.

It only finds byte-identical files. Two photographs of the same page taken
with different framing are not detected.

---

## Places and provenances

The **Places** screen is for putting in order the names that pile up while you
describe. It has two lists, which work alike.

- **Edit** corrects a name wherever it is written down, and completes what is
  known about it: the municipality and province of a place, or the archive and
  date of a provenance.
- **Merging**: tick two or more, choose which name stays, and press **Merge**.
  This cannot be undone. What was known about each is kept, and so is how the
  place was spelled: typing the old spelling in an entry leads to the same place.
- **Delete** takes away what is no longer needed. A place can only be deleted if
  nothing mentions it; deleting a provenance leaves its documents without one.

Above the places, *names that may be written in more than one way* brings
together those that sound alike, such as `Ues` and `Ybi`. Click a pair to tick
it.

### To link

The third tab proposes a place for the documents that have none yet. It reads
it from the names of their folder and file, compared with the places you
already know: those on this list, those you have written in records and, if
[Gramps](#gramps) is connected, those in your tree (marked *in your tree*).

With Gramps connected it also looks at your tree. If the file names an act the
tree has, with the same people, the same kind and the same year
(`BAPTISM MARY BROWN 1802` and Mary Brown's baptism in 1802), it proposes the
place where the tree says it was. That places too the certificates you keep
all together in a folder with no place in its name.

Each proposal says how sure it is, and why:

- **Sure**: the folder or the file is called that (`Parishes/KINGSFORD`), the
  place follows words such as *parish of* or *register office*, your tree has
  the act with its place, or two of these agree.
- **Likely**: it is named among other words, or it is the subject of a title.
- **Doubtful**: it may be a surname (`BAPTISM ANN KINGSFORD`), where an archive
  is (`ARCHIVES OF KINGSFORD`), a county or a region, your tree has several
  people of that name baptised, married or buried in different places, or more
  than one place is named.

Proposals from a folder go together: **Folders** decides all the documents of a
folder at once. What the tree places is grouped by folder and place: the
baptisms of a folder of certificates that the tree puts in Kingsford are a
single decision. What the file contradicts, or what only the file says, comes
apart under **One by one**, with **View** to open the document.

- **Link it** writes the place in the documents and adds it to the list of
  places, linked to the tree when it comes from it.
- **Not this place** stops proposing it for those documents.
- **Link all N sure ones** accepts everything sure at once.
- **Undo the batch** takes back what you last linked in one go, except in
  documents whose place you have changed since.

The place is only written in documents that had none: what you had written is
never touched. **Show** narrows the list to one level.

---

## Gramps

Regesta **reads** your tree to show context beside each document: the
person's identifier, their events, who took part, the citations already
recorded. It never writes to it.

### Connecting it

In **Settings**, give the path to your Gramps `sqlite.db`. It is usually
at `%APPDATA%\gramps\grampsdb\<tree>\sqlite.db` on Windows, or
`~/.gramps/grampsdb/<tree>/sqlite.db` on Linux. With Docker, mount its folder at
`/gramps` and give `/gramps/sqlite.db`.

As there are no accounts, not every folder of the server can be read from here: only the
usual ones of Gramps, `/gramps`, the folder of the tree already connected and those of your
documents. If yours is somewhere else, list its folder in `REGESTA_GRAMPS_ROOTS` and restart.

Regesta copies that file into its own data folder and queries the copy,
so Gramps can be open at the same time and nothing here can reach your tree.
A button refreshes the copy when the tree changes. The new copy is checked before
it takes the place of the one in use: if it is not a readable tree, you are told
and the previous one stays. Refreshing also picks up the names you have corrected
in Gramps: the documents of those people are then found by the new name.

### What is shown of a person

Their events in the tree, oldest first, with who else took part, the notes and
the citations. Marriages are included, with both spouses, although Gramps keeps
them in the family.

### Linking a document to a person

In the document record, search the tree by name and pick the person. The words
may be typed in any order, and the connector between two surnames (`y`, `i`,
`e`, with a Spanish, Catalan or Portuguese profile) may be left out. To choose
between namesakes, point at a match, or go down to it with the arrow keys: a card
shows their main dates and places, parents and spouses. A document
can have several — the couple in a marriage, the heirs in a will, a household in
a census: press **Edit** and add them one by one. Each can be removed on its
own. The link is stored in Regesta, never in Gramps.

Links made here carry no role. To say who was the father and who a witness, mark
the entry on the image and add the people to it.

The **People** screen does this in bulk: it proposes tree candidates for
whoever gives each document its name, using the date to tell namesakes apart.
Where the identification admits no doubt — a unique name and a matching date
— everything can be linked in one go. It is not certain, and is left for you to
confirm, when what the tree dates is another kind of fact (a burial, for a
baptism) or when it has namesakes with no dates. What you confirm is stored as
certain, however sure the proposal was: you have checked it.

Each candidate comes with their identifier, the dates and places the tree has
for their birth, baptism, marriage and death, their parents and their spouse.

If you are sure it is not them, press **Not this person** (or **None of them**,
key `N`): they are not proposed for that document again. The document comes back
if someone else in the tree later fits. **Not now**, instead, only skips it. `←`
takes back the last step while you stay on that screen.

Its **Linked** view lists everyone already attached to a document, from the
record or from an entry. Click the number of documents to see them.

### Correcting and merging people

The **Linked** view is also where the names of the people recorded only in Regesta,
marked *Local*, are put in order:

- **Edit** corrects the name in every document at once. If someone else is already
  recorded by that name, or by a spelling Regesta takes for the same, it offers to
  merge the two.
- **Merging**: tick two or more, choose who stays, and press **Merge**. Whoever stays
  is linked to the documents and entries of all of them, with their roles and notes,
  and keeps the other names as spellings. If two had the same role in the same entry,
  the surest of the two links is kept.
- **They are in the tree after all**: press **Edit**, look for them under *Who they are
  in the tree* and choose them. Their documents become those of the person in Gramps.
- **Delete** takes away whoever no document is linked to any more.

Merging cannot be undone. Typing the old name again records a new person: two people
can share a name, and Regesta does not take them for the same one.

The names of people in the tree are corrected in Gramps, and two of them can only be
merged there: Regesta never writes to your tree.

---

## Adding new documents

Copy them into the indexed folder and they appear on their own, with their
thumbnail and their suggested record, within seconds.

If they do not, the file system notifications are not reaching the container
across the network. Set `REGESTA_POLLING` to `1` and it will poll the
disk instead.

Polling is a last resort, and it is only needed for a folder reached over a
network share (SMB, NFS). Do not use it for a folder on the same machine, even
one that Docker Desktop mounts from Windows: there the notifications work, and
the sweep that runs every few hours catches anything that slips by. Polling
asks the disk about every file in the archive, so on a large archive over a
slow mount it competes with the indexer itself.

Files can be renamed and moved between folders freely: Regesta recognises them
by their contents and keeps everything you wrote. That includes numbering pages
again or swapping two names: each description follows its own image. If you
replace a file with another that was already in the archive, the description of the
one that is gone is kept, and comes back if that file does. If a record read from the file
name has not been reviewed yet, correcting the name corrects it.

You can also switch to another folder altogether, from the home screen. What was
in the previous one is kept, and comes back when you switch back to it.

The text inside PDFs, Word files and web pages is read in the background. With a
large archive, the first time takes a while: the home screen says how many are
left, and until then searching inside them does not find everything.

A file whose text could not be read is not tried again until it changes. To try
those again, `npm run index-text`; in Docker,
`docker exec regesta npm run index-text`.

---

## Backups

What is irreplaceable is your cataloguing work — the documents themselves are
still where they always were.

Every day Regesta saves a complete copy of its database in `backups/`, inside
the data folder (`data/` by default), and keeps the last seven. In **Settings** you see when
the latest one was made, choose how many are kept (`0` turns the automatic ones off), make one right
now and list them. What you choose there wins over `REGESTA_BACKUPS`, which only sets the number
before anyone has chosen.

When a new version has to change the database, Regesta copies it first, also in
`backups/`, as `regesta-before-update-` and the date and time. The last three of these are
kept, apart from the daily ones and even with those turned off. If the copy cannot be made,
Regesta does not start and the database stays as it was.

Those copies are on the same disk as the original, so **copy the data folder
somewhere else too**. If you want a single file, take the latest one in
`backups/` and not `regesta.db`: while Regesta is running, part of your recent
work is in other files beside it.

### Going back to a backup

1. Stop Regesta.
2. In the data folder, move `regesta.db`, `regesta.db-wal` and `regesta.db-shm`
   somewhere else. The last two may not be there.
3. Copy the backup you want out of `backups/` and name it `regesta.db`.
4. Start Regesta.

To undo an update, put back the copy made before it and start the version of Regesta you had:
the new one would change it again. What you did after updating is not in that copy.

### A readable copy

**Export now**, in Settings next to the backups, dumps everything to CSV and plain text
beside the database: one row per document, the entries, who appears in each,
the places, the tags, the classification scheme, and a `.txt` per described
document for the long transcriptions. The name of each `.txt` ends in the number of
the document. Exporting deletes nothing, so the folder may still hold texts from
earlier exports, under the names they had then.

Those files are readable with any spreadsheet or text editor, without
Regesta. That is the point: if in ten years this program no longer
starts, the work survives.

---

## Settings

What belongs to the archive and not to your screen, and a few choices of your own.

**The archive.** The indexed folder (only folders the administrator allowed can be chosen) and the connection
with Gramps are here, with the language of the file names below. **Your work** has the backups and the
readable copy. **In this browser** has the order in which dates are read and shown (day/month/year,
month/day/year or year-month-day), the default citation style, and which date a citation gives as the day
of consultation: the one in the provenance, or always today. Those three are kept per browser.

### Language of the file names

The **profile** is the vocabulary of your file names: which word says *baptism*,
which misspellings to tolerate, which letters count as the same when comparing
names. It is not the language of the interface, which is chosen at the top and is
yours alone: an archive of Spanish files is read in Spanish whoever looks at it,
and in whatever language they look at it.

Choosing another one shows first what it would do: how many suggested records
would be read again, and how many names of people and places would be matched in
a new way. Nothing changes until you confirm. Then:

- The suggested records still waiting are read again with the new vocabulary.
- What you accepted, corrected or dismissed is not touched, and no document or
  name is changed.
- The keys used to compare names are worked out again, and so is the matching
  with your Gramps tree.

The profile chosen here wins over the `REGESTA_PROFILE` variable, and the screen
says which of the two is in use. If you use a file of your own through that
variable, it stays in use until you choose one of the bundled ones here. Profiles
marked as *worked example* have not been tried on a real archive.

---

## Keyboard shortcuts

### In the viewer

| Key | Action |
|---|---|
| `←` `→` | Previous and next document |
| `+` `−` | Zoom in and out |
| `0` | Fit to the window |
| `F` | Find inside the document |
| `Enter` | Next match (`Shift+Enter`: previous) |
| `L` | Reading mode |
| `I` | Invert |
| `A` | Adjustments panel |
| `M` | Mark an entry |
| `R` | Reset the adjustments |
| `Backspace` | Back to the previous document |
| `Esc` | Close |

### In the review

| Key | Action |
|---|---|
| `Enter` | Accept |
| `C` | Correct |
| `N` | Not a record — then `1`–`7` say what it is |
| `→` | Skip |
| `V` | View the document |

### General

| Key | Action |
|---|---|
| `E` | Collapse or expand the browser |
| `Tab` `Enter` | Go through what is on screen, and press it |
| `←` `→` `↑` `↓` | In a list of documents, from one card to another |
| `X` | Tick the document (`Shift+X`: all up to that one) |
| `←` `→` | In the side browser, close and open a branch |

---

## If something goes wrong

**The container restarts while reading the text of the documents** (exit code
137) — It ran out of memory on a very large PDF. On starting again, Regesta skips
that PDF and carries on with the rest. To read it too, raise `mem_limit` in
`docker-compose.yml` (to `4g`, for instance), start the container again and run
`docker exec regesta npm run index-text`.

**The search finds nothing inside a document.** Its text may not have been read
yet: the home screen says so. Or it may be a scan, with no text in it.

**A document I just copied does not appear.** Folder watching may not be
getting notifications across a network share. Set `REGESTA_POLLING` to
`1` and restart, or press **Check for new documents** on the home screen to
force a sweep. Only do so for a network share: on a folder mounted from the
same machine it only slows indexing down.

**The container stops by itself, with exit code 137.** The system ran out of
memory (`docker inspect` shows `OOMKilled: true`). Regesta reads the text of a
file by loading it whole, so a file of several hundred MB can exhaust the
memory of a small container. Files over 300 MB are skipped and listed as
unreadable; change the limit with `REGESTA_MAX_TEXT_MB`, or give the container
more memory. Add `restart: unless-stopped` to `docker-compose.yml` so that it
starts again by itself.

**After an update it does not start, and the log says "Nothing has been changed".** The new
version has to change the database and could not copy it first. The message ends with the
reason: usually a full disk, or a data folder it cannot write to. Fix that and start it again.

**Duplicates and suggestions to review keep piling up.** Older versions
indexed the copies inside Synology's `#snapshot` folder, one more set with every
snapshot. Update or rebuild the image: on its first start Regesta removes those copies and
logs how many, keeping any that carry your own work.

**The container shows as "unhealthy" and the log fills with `ENOSPC`.** The
system has run out of file watchers. Regesta skips Synology's `#snapshot`,
`@eaDir` and `#recycle` folders, and when watchers do run out it stops watching
and relies on the periodic sweep. If you still see this, you are running an
older version: update or rebuild the image (see the README).

**The record types come out as "Unclassified".** The archive profile does not
know your vocabulary. Run `npm run detect-profile -- --root "your/folder"`
and see [profiles/README.md](../profiles/README.md).

**A document shows an impossible year.** The file name holds a number that
looks like a date — a bundle reference code, a download identifier. It is
flagged rather than hidden, so you can correct it by hand.

**Gramps says the copy cannot be read.** Check that the path points at the
`sqlite.db` itself, not at the folder above it, and connect it again from
**Settings**.

**The container cannot see my folder.** Only what you mount exists inside it.
Check the `volumes` section of `docker-compose.yml` and restart.

**"That folder cannot be indexed from here."** Only `/documents` and the folders
indexed before can be chosen from the interface, because whatever is indexed can
be read by anyone on your network. If you mount another one, list them all in
`REGESTA_ROOTS` (`/documents:/documents-2`) and restart.

**"A Gramps tree cannot be read from that folder."** Your tree is outside the folders
allowed by default. Add its folder to `REGESTA_GRAMPS_ROOTS` and restart. Once set, that is
the whole list. A tree connected before can still be refreshed.

**"Regesta does not answer to the name…"** You are reaching it through a domain
name. Any web page could use one of its own to get into your archive, so yours
has to be declared: add it to `REGESTA_HOSTS` and restart. IP addresses and
local names (`nas`, `nas.local`) need nothing.
