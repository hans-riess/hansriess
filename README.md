# My Academic Website
Developed by Hans Riess.

## Tests and CI

`python manage.py test academic` runs the suite. GitHub Actions runs it on every
push to `main` and on every pull request, alongside a second job that installs
LaTeX and builds a real PDF from the sample fixture — so a broken style file or
an unresolved cross-reference fails the build rather than surfacing the next
time someone hits Download CV. The generated `cv.pdf`, `cv.tex` and `cv.log` are
attached to the run as artifacts.

Both jobs need PostgreSQL: some early migrations are not SQLite compatible.

## CV generation

`python manage.py generate_cv` renders the CV from the database as a plain,
black-on-white academic job-market CV and attaches the PDF to the profile.
`/cv/` (the CV button) runs it on every request and serves the result. A footnote
on page 1 gives the build time ("Last updated ..."). If a download shows an old
time, the rebuild failed and the stored copy was served instead; the failure is
logged from `academic.views` with the LaTeX error lines. The LaTeX body is assembled in `academic/cv_builder.py`;
typesetting lives in `academic/tex/academic-cv.sty`. Requires `pdflatex` (see
`texlive.packages`).

`/cv/tex/` shows the LaTeX source of that PDF as plain text, built fresh on each
request. It is a single self-contained file: the style file is pasted into its
preamble, so `pdflatex cv.tex` run twice (the second pass resolves the `[J3]`-style
cross-references) reproduces the CV with nothing else alongside it. The PDF is
compiled from exactly this file. When a custom uploaded CV is being served
instead, there is no source and `/cv/tex/` returns 404.

Sponsored research and teaching come ahead of the publication list, and
sponsored research comes ahead of appointments so that the funded projects fit
on the first page:

> Research Interests · Education · **Sponsored Research** · Appointments ·
> **Teaching and Mentoring** · Publications · Presentations · Technical
> Contributions · Fellowships and Awards · Service

Sections with no data are skipped, so the document fills in as content is added
through the admin.

Entries that can be cross-referenced are numbered within a series — `[G]`
funded projects, `[PR]` proposals, `[J]` journal articles, `[C]` conference
proceedings, `[S]` papers under review, `[P]` preprints, `[T]` talks, `[D]`
delivered products, `[I]` technical innovations, `[R]` technical reports.
Numbers count down, so the last entry of a series is 1 and an entry keeps its
number as new ones are added above it.

Work in review is entered with Status *In review* and the target venue in
Journal; it is cited by its arXiv ID and closes with "Submitted to *venue*".
Journal articles and preprints in review appear by default, under Papers Under
Review. Conference papers in review join them there, and preprints with no
submission pending (Status *Published*, or *Rejected* for one that was turned
down and left on arXiv) get a Preprints subsection, but both only when "show all
references" is ticked on the profile.

Prose fields may contain `[[ref:some-slug]]`, which renders as a live
cross-reference such as `[J3]` to whichever entry carries that `cv_ref_slug`.

A paper whose only link is an uploaded PDF is linked by the site's short address,
`<website>/paper/<slug>/`, rather than the S3 URL the file sits at; an uploaded
poster likewise gets `<website>/talk/<slug>/poster/`, and uploaded slides
`<website>/talk/<slug>/slides/`. Those routes redirect to the file, so the CV's
links survive replacing the upload. This needs the profile's Website set and a
Slug on the entry (the admin fills it in from the title); without either, the S3
URL is printed instead. A URL or DOI on the paper still takes precedence over
the upload. A talk prints one link: its poster if one is uploaded, else its
slides, else its event page. A talk on a paper the CV already lists is not cited
on its own, so its slides do not appear.

Slides for a paper are uploaded on the paper itself (Materials → Slides), with
no talk entry needed, and are served at `<website>/paper/<slug>/slides/`. They
are not yet linked from the CV or the home page.

To check a change to the layout without touching the real database, load the
sample data — representative rows for every section, **not** a copy of the live
content — into a scratch database and build from that:

```
python manage.py loaddata cv_sample
python manage.py generate_cv --keep-tex   # leaves cv.tex and cv.log in temp_cv/
```

## Site data for AI tools

`/sitedata/data.json` serves the CV as structured JSON, built fresh on every
request, for use as context when drafting applications with an AI tool. It lists
what the public CV lists, in the same order and under the same numbers (`[J3]`,
`[G1]`, ...), with ISO dates, numeric amounts, and `[[ref:slug]]` resolved to the
title and number of the entry it points at. Bio, contact details, links and paper
abstracts come along; nothing the site hides does — references the CV filters
out, the venue that rejected a preprint, and a password-protected grant's
description and password all stay out. The export lives in
`academic/site_data.py`.

`python manage.py export_site_data -o data.json` writes the same JSON to a file
(`-o -` prints it).

## Poster

`/poster/` is the interactive poster for the IEEE CDC 2026 Meet the Faculty Candidates
session: a 16:9 page that loops through three animated scenes, with boxes of detail
that open when the pointer is on an item. Press `?` on the page for its keys.

It is a folder of plain files, `public/poster/`, with its scripts, fonts and images
beside `index.html`. WhiteNoise serves everything under `public/` from the site root
(`WHITENOISE_ROOT` in `hansriess/settings.py`), so no view, template or database row
is involved, and the page does not depend on S3.

The home page links to it with a tile in the row of icons under the name, after the CV
and TeX tiles. Untick "Show poster" on the profile in the admin to hide the tile; the
page itself stays at `/poster/`.

The poster is developed in another repository, in its `poster/` folder, and this is a
copy of that folder without `tools/` and `README.md`. To publish a newer version,
replace the copy from a checkout of that repository and commit the result:

```
rm -rf public/poster
git -C <path to that checkout> archive origin/main poster | tar -x -C public --exclude='poster/tools' --exclude='poster/README.md'
```

`PosterPageTests` checks that the page and every file it names are served.

## Features
Developed/planning many features to make it easier for researchers to interact with my work.

### Completed
* Basic landing page design
  * basic info and bio
  * publications list
  * contact info icons
* Chalkboard redesign
  * Carousel with math figures

### In progress...
* Organized publications page from Reference objects
  * thumbnail images for each paper
  * my name bolded
  * info about first author 
* Automatic CV generation

### Wish list 
* Generate page for each publication
  * interactive link from the publication list on main page
  * embedded .pdf of paper
  * abstract and keywords
  * names, headshots, and institutions of coauthors
  * AI chat about paper 
* Utilize [Google scholar](https://serpapi.com/google-scholar-api) API to automatically update publicaitons list
* Interactive hypergraph / map of coauthor locations with headshots displaying on hover
* Keyword interactive graph or world cloud like graphic
* Research page automatically generated from publications by AI
* Meeting booking system
  * not using a 3rd party API
  * directly use google calendar and Zoom APIs

## Correcting CV entries through the API

`/api/cv/` is a small JSON API for fixing CV entries without opening the admin:
a typo in a venue, a note on a talk. It reads and updates existing rows only. It
cannot create or delete rows, change uploaded files or relations, or read or set
a grant's page password. The code and the full list of routes are in
`academic/api.py`.

It is off until the `CV_API_TOKEN` config var is set (with it unset every route
answers 404). Generate a long random token, then set it on Heroku:

```
python -c "import secrets; print(secrets.token_urlsafe(32))"
heroku config:set CV_API_TOKEN=<token>
```

Requests send it as `Authorization: Bearer <token>`:

```
curl -H "Authorization: Bearer $CV_API_TOKEN" https://hansriess.com/api/cv/lookup/T12/
curl -X PATCH -H "Authorization: Bearer $CV_API_TOKEN" -H "Content-Type: application/json" \
     -d '{"note": "Invited by L. Lafforgue."}' "https://hansriess.com/api/cv/talk/42/?dry_run=1"
```

`lookup/<tag>/` maps a CV number to its row using the same numbering as the PDF.
`?dry_run=1` validates a change and returns the diff without saving. Each saved
change appears in the row's History in the admin, made by the user `cv-api`.
To revoke access, unset the config var or change it.

