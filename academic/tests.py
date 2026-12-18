import datetime
import json
import os
import re
import shutil
import tempfile
from io import StringIO
from unittest import mock
from urllib.parse import urljoin

from django.contrib import admin
from django.contrib.auth.models import User
from django.contrib.staticfiles import finders
from django.core.files.base import ContentFile
from django.core.management import CommandError, call_command
from django.conf import settings
from django.test import RequestFactory, SimpleTestCase, TestCase, override_settings
from django.urls import reverse

from academic import cv_builder, views
from academic.models import (Award, Course, Demo, Education, Experience, Grant, Profile,
                             Proposal, Reference, Review, Service, Student, Talk, TechReport)


class AdminFormTests(TestCase):
    """Every registered admin must be able to build its change form.

    `manage.py check` does not catch a stale name in `fields`/`fieldsets`: those
    may legitimately refer to form fields rather than model fields, so Django
    only raises when the form is actually constructed — which happens on the
    first request to the change page, in production. A `completed_before_hire`
    left behind in ReferenceAdmin after the field was dropped from the model got
    through exactly that gap, so build every form here instead.
    """

    def setUp(self):
        self.factory = RequestFactory()
        self.user = User.objects.create_superuser('admin', 'a@example.com', 'pw')

    def _request(self):
        request = self.factory.get('/admin/')
        request.user = self.user
        return request

    def test_every_admin_builds_its_form(self):
        for model, model_admin in admin.site._registry.items():
            with self.subTest(model=model.__name__):
                model_admin.get_form(self._request())()

    def test_every_inline_builds_its_formset(self):
        request = self._request()
        for model, model_admin in admin.site._registry.items():
            for inline in model_admin.get_inline_instances(request):
                with self.subTest(model=model.__name__, inline=type(inline).__name__):
                    inline.get_formset(request)

    def test_reference_list_says_where_each_paper_lands(self):
        profile = Profile.objects.create(name="Hans Riess")
        preprint = Reference.objects.create(title="P", authors="H. Riess", year=2024,
                                            medium='preprint', status='published')
        column = admin.site._registry[Reference].cv_subsection
        self.assertEqual(column(preprint),
                         "Preprints (hidden: tick 'Show all references' on the profile)")
        profile.cv_show_all_references = True
        profile.save()
        self.assertEqual(column(preprint), "Preprints")
        # A rejected submission left on arXiv is still a Preprint.
        preprint.status = 'rejected'
        self.assertEqual(column(preprint), "Preprints")
        preprint.status = 'in_review'
        self.assertEqual(column(preprint), "Papers Under Review")
        preprint.medium = 'thesis'
        self.assertEqual(column(preprint), "—")

    def test_every_admin_can_render_its_changelist(self):
        request = self._request()
        for model, model_admin in admin.site._registry.items():
            with self.subTest(model=model.__name__):
                model_admin.get_changelist_instance(request)


class ReferenceClassificationTests(TestCase):
    """The publication-list placement and status filter, which are pure derivations."""

    def _reference(self, **kwargs):
        return Reference(title="T", authors="H. Riess", year=2026, **kwargs)

    def test_category_follows_medium_refereed_and_status(self):
        cases = [
            (dict(medium='journal_article', status='published'), 'journal'),
            (dict(medium='journal_article', status='in_review'), 'submitted'),
            (dict(medium='conference_proceedings', refereed=True), 'proc_refereed'),
            (dict(medium='conference_proceedings', refereed=False), 'proc_nonrefereed'),
            (dict(medium='conference_proceedings', status='accepted', refereed=True), 'proc_refereed'),
            (dict(medium='conference_proceedings', status='in_review', refereed=True), 'submitted_conf'),
            (dict(medium='preprint', status='in_review'), 'submitted'),
            (dict(medium='preprint', status='published'), 'preprints'),
            (dict(medium='thesis', status='published'), ''),
            (dict(medium='journal_article', status='rejected'), ''),
            (dict(medium='preprint', status='rejected'), 'preprints'),
        ]
        for kwargs, expected in cases:
            with self.subTest(**kwargs):
                self.assertEqual(self._reference(**kwargs).get_category(), expected)

    def test_status_filter(self):
        # Accepted and published always show; in review only for journals and
        # preprints. Conference submissions and standalone preprints — including
        # one whose submission was rejected — need "show all"; any other
        # rejected work never shows, even with it.
        cases = [
            (dict(medium='journal_article', status='published'), True, True),
            (dict(medium='journal_article', status='accepted'), True, True),
            (dict(medium='journal_article', status='in_review'), True, True),
            (dict(medium='preprint', status='in_review'), True, True),
            (dict(medium='conference_proceedings', status='in_review'), False, True),
            (dict(medium='preprint', status='published'), False, True),
            (dict(medium='journal_article', status='rejected'), False, False),
            (dict(medium='preprint', status='rejected'), False, True),
            (dict(medium='conference_proceedings', status='rejected'), False, False),
        ]
        for kwargs, default, show_all in cases:
            with self.subTest(**kwargs):
                ref = self._reference(**kwargs)
                self.assertIs(ref.show_on_cv(show_all=False), default)
                self.assertIs(ref.show_on_cv(show_all=True), show_all)

    def test_publication_date_orders_within_a_year(self):
        march = self._reference(medium='journal_article', publication_date=datetime.date(2026, 3, 1))
        october = self._reference(medium='journal_article', publication_date=datetime.date(2026, 10, 1))
        self.assertLess(march.cv_sort_key(), october.cv_sort_key())


class TalkClassificationTests(TestCase):
    """Every talk is a presentation, workshops and tutorials included."""

    def _talk(self, **kwargs):
        return Talk(title="T", venue="V", date=datetime.date(2026, 1, 1), **kwargs)

    def test_workshop_invitation_is_a_conference_presentation(self):
        talk = self._talk(talk_type='workshop', invited=True)
        self.assertEqual(talk.get_category(), 'invited_conf')

    def test_a_tutorial_is_a_talk_without_proceedings(self):
        # Even at a conference with proceedings, a tutorial is not cited as a paper.
        self.assertEqual(self._talk(talk_type='tutorial').get_category(), 'no_proc')
        self.assertEqual(self._talk(talk_type='tutorial', proceedings=True).get_category(),
                         'no_proc')
        self.assertEqual(self._talk(talk_type='tutorial', invited=True).get_category(),
                         'invited_conf')

    def test_uninvited_talks_are_contributed(self):
        for talk_type in ('seminar', 'colloquium', 'guest_lecture', 'webinar', 'poster'):
            with self.subTest(talk_type=talk_type):
                self.assertEqual(self._talk(talk_type=talk_type).get_category(), 'no_proc')

    def test_an_invited_seminar_is_an_invited_talk(self):
        # Job-market CVs count invited seminars and colloquia as invited talks,
        # not only invited conference presentations.
        for talk_type in ('seminar', 'colloquium'):
            with self.subTest(talk_type=talk_type):
                talk = self._talk(talk_type=talk_type, invited=True)
                self.assertEqual(talk.get_category(), 'invited_conf')

    def test_proceedings_only_count_for_conference_talks(self):
        talk = self._talk(talk_type='seminar', invited=True, proceedings=True)
        self.assertEqual(talk.get_category(), 'invited_conf')
        talk = self._talk(talk_type='conference', proceedings=True)
        self.assertEqual(talk.get_category(), 'proc_nonrefereed')


class CvBuilderTests(TestCase):
    """The document builds, and skips sections that have no data."""

    def test_builds_with_only_a_profile(self):
        profile = Profile.objects.create(name="Hans Riess")
        tex = cv_builder.build_document(profile)
        self.assertIn(r'\begin{document}', tex)
        self.assertIn(r'\end{document}', tex)
        # No data, so no sections were emitted. The preamble defines \cvsection,
        # so look only at the body.
        body = tex.split(r'\begin{document}', 1)[1]
        self.assertNotIn(r'\cvsection', body)

    def test_first_page_says_when_it_was_built(self):
        profile = Profile.objects.create(name="Hans Riess")
        built = datetime.datetime(2026, 10, 12, 14, 5, tzinfo=datetime.timezone.utc)
        body = cv_builder.build_document(profile, generated_at=built).split(r'\begin{document}', 1)[1]
        # In the site's time zone, under the header so it lands on page 1.
        self.assertIn(r'\cvupdated{Last updated October 12, 2026, 10:05 AM EDT.}', body)
        self.assertLess(body.index(r'\end{cvheader}'), body.index(r'\cvupdated'))

    def test_document_is_self_contained(self):
        """The style file is pasted into the preamble, so cv.tex compiles alone."""
        profile = Profile.objects.create(name="Hans Riess")
        tex = cv_builder.build_document(profile)
        self.assertNotIn(r'\usepackage{academic-cv}', tex)
        self.assertIn(r'\newcommand{\cventry}', tex)
        # Package-only lines would break or truncate a document preamble.
        self.assertNotIn(r'\endinput', tex)
        self.assertNotIn(r'\ProvidesPackage', tex)
        # The style's @-macros are only legal between these, and before the body.
        start, end = tex.index(r'\makeatletter'), tex.index(r'\makeatother')
        self.assertLess(start, tex.index(r'\newif\ifcv@afterheading'))
        self.assertLess(tex.index(r'\newcommand{\cvplain}'), end)
        self.assertLess(end, tex.index(r'\begin{document}'))

    def test_latex_specials_and_cross_references_survive_escaping(self):
        self.assertEqual(cv_builder.clean("100% of A&B"), r"100\% of A\&B")
        self.assertEqual(cv_builder.clean("see [[ref:my-paper]]"), r"see \ref{cv:my-paper}")

    def test_candidate_is_bolded_once_in_an_author_list(self):
        rendered = cv_builder.format_authors("A. Other, B. Third, and H. Riess", "Riess")
        self.assertEqual(rendered.count(r'\textbf{'), 1)
        self.assertIn(r'and \textbf{H. Riess}', rendered)


class SectionBuilderTests(TestCase):
    """Which model feeds which section, and what gets left out."""

    def setUp(self):
        self.profile = Profile.objects.create(name="Hans Riess", institution="Georgia Tech")

    def test_reviews_and_service_split_into_subsections(self):
        Review.objects.create(venue="Automatica", kind='journal_review',
                              year=2026, manuscript_count=1)
        Review.objects.create(venue="Compositionality", kind='editorial_board',
                              role="Associate Editor", year=2026)
        Review.objects.create(venue="Learning on Graphs", kind='conference_review', year=2024)
        Service.objects.create(title="Game Theory session", role='co_chair',
                               organization="CDC", service_type='conference', year=2022)

        lines = cv_builder.build_service(self.profile)
        tex = "\n".join(lines)

        # Editorial work sits with journal reviewing, not with conference work.
        self.assertIn("Editorial Service and Journal Reviewing", tex)
        self.assertIn(r"\textbf{Associate Editor}, Compositionality", tex)
        self.assertIn(r"\textbf{Reviewer}, Automatica, 2026 (1 manuscript)", tex)
        self.assertIn("Conference Reviewing and Program Committees", tex)
        self.assertIn("Conference Organization and Session Chairs", tex)

    def test_service_alone_does_not_emit_review_subsections(self):
        Service.objects.create(title="Seminar", role='organizer',
                               organization="Penn", service_type='seminar', year=2020)
        tex = "\n".join(cv_builder.build_service(self.profile))
        self.assertNotIn("Reviewer", tex)
        self.assertIn("Other Professional Service", tex)

    def test_teaching_lists_courses_and_talks_are_presentations(self):
        Course.objects.create(title="Elementary Statistics", course_code="MATH 103",
                              institution="College of Charleston", semester='fall',
                              year=2024, attendee_count="~30")
        Course.objects.create(title="Applied Category Theory", course_format='workshop',
                              institution="ACC", semester='spring', year=2026)
        # Neither a tutorial lecture nor a workshop invitation is teaching.
        Talk.objects.create(title="Applied sheaf theory", venue="ACC",
                            talk_type='tutorial', date=datetime.date(2026, 5, 1))
        Talk.objects.create(title="Lattice theory", venue="BIRS", talk_type='workshop',
                            invited=True, date=datetime.date(2023, 2, 1))

        teaching = "\n".join(cv_builder.build_teaching_and_mentoring(self.profile))
        self.assertIn(r"\cvsection{Teaching}", teaching)
        self.assertIn("Elementary Statistics (MATH 103)", teaching)
        self.assertIn("Enrollment: ", teaching)
        self.assertIn("Applied Category Theory (workshop)", teaching)
        self.assertNotIn("Applied sheaf theory", teaching)
        self.assertNotIn("BIRS", teaching)

        presentations = "\n".join(cv_builder.build_presentations(self.profile))
        self.assertIn("Invited Talks", presentations)
        self.assertIn("BIRS", presentations)
        self.assertIn("Contributed Talks and Posters", presentations)
        self.assertIn("Applied sheaf theory,'' tutorial presented at \\textit{ACC}",
                      presentations)

    def test_teaching_is_newest_first_by_semester(self):
        Course.objects.create(title="Spring course", institution="X", semester='spring', year=2024)
        Course.objects.create(title="Fall course", institution="X", semester='fall', year=2024)
        tex = "\n".join(cv_builder.build_teaching_and_mentoring(self.profile))
        self.assertLess(tex.index("Fall course"), tex.index("Spring course"))

    def test_mentoring_joins_teaching_under_one_heading(self):
        Course.objects.create(title="Elementary Statistics", institution="X",
                              semester='fall', year=2024)
        Student.objects.create(name="Nivar Anwer", level='masters', institution="Georgia Tech",
                               start_date=datetime.date(2026, 4, 1))
        tex = "\n".join(cv_builder.build_teaching_and_mentoring(self.profile))
        self.assertIn(r"\cvsection{Teaching and Mentoring}", tex)
        self.assertIn(r"\cvsubsection{Student Mentoring}", tex)

    def test_a_talk_linked_to_a_listed_paper_is_not_cited_twice(self):
        paper = Reference.objects.create(
            title="Quantale-enriched co-design", authors="H. Riess", year=2026,
            medium='conference_proceedings', refereed=True, status='published',
            journal="Proc. CDC")
        Talk.objects.create(title="Quantale-enriched co-design", venue="CDC",
                            talk_type='conference', proceedings=True,
                            date=datetime.date(2026, 12, 1), reference=paper)

        tex = "\n".join(cv_builder.build_publications(self.profile)
                        + cv_builder.build_presentations(self.profile))
        self.assertEqual(tex.count("Quantale-enriched co-design"), 1)

    def test_conference_submissions_and_preprints_need_show_all(self):
        Reference.objects.create(
            title="Sheaf coordination", authors="H. Riess", year=2027,
            medium='conference_proceedings', refereed=True, status='in_review',
            journal="Proc. CDC", arxiv_id="2701.00001")
        Reference.objects.create(
            title="Lattice diffusion", authors="H. Riess", year=2024,
            medium='preprint', status='rejected', journal="Proc. ICASSP",
            arxiv_id="2401.00001")

        tex = "\n".join(cv_builder.build_publications(self.profile))
        self.assertNotIn("Sheaf coordination", tex)
        self.assertNotIn("Lattice diffusion", tex)

        self.profile.cv_show_all_references = True
        tex = "\n".join(cv_builder.build_publications(self.profile))
        # A submission is not listed among the accepted proceedings.
        self.assertNotIn("Conference Proceedings", tex)
        submitted = tex[tex.index("Papers Under Review"):tex.index("Preprints")]
        self.assertIn("Sheaf coordination", submitted)
        self.assertIn(r"Submitted to \textit{Proc. CDC}", submitted)
        preprints = tex[tex.index("Preprints"):]
        self.assertIn("Lattice diffusion", preprints)
        self.assertIn("arXiv:2401.00001, 2024.", preprints)
        # The venue that turned it down is never named.
        self.assertNotIn("ICASSP", tex)

    def test_journal_and_conference_submissions_share_a_subsection(self):
        self.profile.cv_show_all_references = True
        Reference.objects.create(title="Journal submission", authors="H. Riess", year=2026,
                                 medium='journal_article', status='in_review', journal="TAC")
        Reference.objects.create(title="Conference submission", authors="H. Riess", year=2027,
                                 medium='conference_proceedings', status='in_review',
                                 journal="CDC")
        tex = "\n".join(cv_builder.build_publications(self.profile))
        self.assertEqual(tex.count("Papers Under Review"), 1)
        self.assertIn(r"\cvcite{S2}{\textbf{H. Riess}, ``Conference submission", tex)
        self.assertIn(r"\cvcite{S1}{\textbf{H. Riess}, ``Journal submission", tex)

    def test_papers_under_review_lead_the_publications(self):
        Reference.objects.create(title="Published paper", authors="H. Riess", year=2025,
                                 medium='journal_article', journal="TAC")
        Reference.objects.create(title="Journal submission", authors="H. Riess", year=2026,
                                 medium='journal_article', status='in_review', journal="TAC")
        tex = "\n".join(cv_builder.build_publications(self.profile))
        self.assertLess(tex.index("Papers Under Review"), tex.index("Journal Articles"))

    def test_empty_sections_are_skipped(self):
        for build in (cv_builder.build_interests, cv_builder.build_education,
                      cv_builder.build_appointments, cv_builder.build_sponsored_research,
                      cv_builder.build_teaching_and_mentoring, cv_builder.build_publications,
                      cv_builder.build_presentations, cv_builder.build_service):
            with self.subTest(build=build.__name__):
                self.assertEqual(build(self.profile), [])
        self.assertEqual(cv_builder.build_technical_contributions(), [])
        self.assertEqual(cv_builder.build_awards(), [])

    def test_funded_awards_and_proposals_are_listed_apart(self):
        Grant.objects.create(title="SEAMAN", funding_agency="DARPA", role='pi',
                             amount=180687, grant_number="HR0011-25-3-0235")
        tex = "\n".join(cv_builder.build_sponsored_research(self.profile))
        self.assertIn("Funded Projects", tex)
        # The sponsor and award number get a line of their own.
        self.assertIn(r"{DARPA, HR0011-25-3-0235.\newline Role: Principal Investigator.", tex)
        self.assertIn("$180,687", tex)
        self.assertIn("Role: Principal Investigator.", tex)
        # The candidate is PI of record by default, which the role already says.
        self.assertNotIn("PI:", tex)
        # No proposals exist, so that subsection stays out.
        self.assertNotIn("Proposals", tex)

        Proposal.objects.create(title="ARGUS", sponsor="DARPA", amount_requested=2100000,
                                date_abstract_submitted=datetime.date(2026, 6, 30))
        tex = "\n".join(cv_builder.build_sponsored_research(self.profile))
        self.assertIn(r"\cvsubsection{Proposals}", tex)
        self.assertIn(r"\cventry{PR1}{\textbf{ARGUS}}{Jun 2026}{DARPA.\newline ", tex)
        self.assertIn(r"Amount requested: \$2,100,000.", tex)

    def test_dissertation_is_listed_under_its_degree(self):
        Education.objects.create(degree_type="Ph.D.", field_of_study="ESE",
                                 institution="Penn", graduation_year=2022,
                                 thesis_title="Lattice Theory in Multi-Agent Systems",
                                 advisor="Robert Ghrist", is_dissertation=True)
        tex = "\n".join(cv_builder.build_education(self.profile))
        self.assertIn("Dissertation: ``Lattice Theory in Multi-Agent Systems.''", tex)
        self.assertIn("Advisor: Robert Ghrist.", tex)


class CvLayoutTests(TestCase):
    """The job-market layout: section order, numbering, and no colour."""

    def setUp(self):
        self.profile = Profile.objects.create(name="Hans Riess, Ph.D.",
                                              email="hans@example.com",
                                              website="https://hansriess.com/")

    def test_sponsored_research_and_teaching_come_before_publications(self):
        Grant.objects.create(title="SEAMAN", funding_agency="DARPA", role='pi')
        Course.objects.create(title="Statistics", institution="X", semester='fall', year=2024)
        Reference.objects.create(title="A paper", authors="H. Riess", year=2024,
                                 medium='journal_article', journal="TAC")
        Talk.objects.create(title="A talk", venue="V", talk_type='seminar', invited=True,
                            date=datetime.date(2025, 1, 1))
        tex = cv_builder.build_document(self.profile)
        order = [tex.index(r'\cvsection{%s}' % name) for name in
                 ("Sponsored Research", "Teaching", "Publications", "Presentations")]
        self.assertEqual(order, sorted(order))

    def test_sponsored_research_comes_before_appointments(self):
        """So that the funded projects fit on the first page."""
        Education.objects.create(degree_type="Ph.D.", field_of_study="ESE",
                                 institution="Penn", graduation_year=2022)
        Grant.objects.create(title="SEAMAN", funding_agency="DARPA", role='pi')
        Experience.objects.create(title="Research Scientist II", institution="Georgia Tech",
                                  start_date=datetime.date(2025, 2, 1))
        tex = cv_builder.build_document(self.profile)
        order = [tex.index(r'\cvsection{%s}' % name) for name in
                 ("Education", "Sponsored Research", "Appointments")]
        self.assertEqual(order, sorted(order))

    def test_header_is_the_plain_name_with_contact_details(self):
        tex = "\n".join(cv_builder.build_header(self.profile))
        self.assertIn(r'\cvname{Hans Riess}', tex)
        self.assertIn(r'\href{mailto:hans@example.com}{hans@example.com}', tex)
        self.assertIn(r'\href{https://hansriess.com/}{hansriess.com}', tex)

    def test_numbers_count_down_and_proceedings_share_a_series(self):
        for year, refereed in ((2022, True), (2024, True), (2026, False)):
            Reference.objects.create(title="Paper %d" % year, authors="H. Riess", year=year,
                                     medium='conference_proceedings', refereed=refereed,
                                     journal="Proc. %d" % year)
        tex = "\n".join(cv_builder.build_publications(self.profile))
        # Refereed proceedings print first, so they take the higher numbers even
        # though the non-refereed paper is newer.
        self.assertIn(r'\cvcite{C3}{\textbf{H. Riess}, ``Paper 2024', tex)
        self.assertIn(r'\cvcite{C2}{\textbf{H. Riess}, ``Paper 2022', tex)
        self.assertIn(r'\cvcite{C1}{\textbf{H. Riess}, ``Paper 2026', tex)

    def test_cross_references_point_at_the_numbered_entry(self):
        Reference.objects.create(title="A paper", authors="H. Riess", year=2024,
                                 medium='journal_article', journal="TAC",
                                 cv_ref_slug="a-paper")
        tex = "\n".join(cv_builder.build_publications(self.profile))
        self.assertIn(r'\cvcite{J1}{\label{cv:a-paper}', tex)

    def test_marker_key_only_names_markers_in_use(self):
        Reference.objects.create(title="A paper", authors="H. Riess", year=2024,
                                 medium='journal_article', alphabetical_order=True)
        tex = "\n".join(cv_builder.build_publications(self.profile))
        self.assertIn("Authors listed alphabetically", tex)
        self.assertNotIn("Shared first authorship", tex)

    def test_style_file_uses_no_colour(self):
        path = os.path.join(os.path.dirname(cv_builder.__file__), 'tex', 'academic-cv.sty')
        with open(path, encoding='utf-8') as sty:
            source = sty.read()
        self.assertNotIn('xcolor', source)
        self.assertNotIn(r'\color', source)
        self.assertNotIn(r'\definecolor', source)


class CvFileLinkTests(TestCase):
    """Uploaded papers, posters and slides are linked by the site's short slug
    address, not the S3 URL the file happens to sit at."""

    def setUp(self):
        self.profile = Profile.objects.create(name="Hans Riess", website="https://hansriess.com/")

    def _paper(self, **fields):
        # Naming the file is enough for .url; nothing is written to storage.
        defaults = dict(title="A paper", authors="H. Riess", year=2024,
                        medium='journal_article', journal="TAC",
                        pdf_file='references/papers/a-paper.pdf')
        defaults.update(fields)
        return Reference.objects.create(**defaults)

    def test_uploaded_paper_links_to_its_slug_address(self):
        ref = self._paper(slug="a-paper")
        entry = cv_builder.format_reference(ref, self.profile)
        self.assertIn(r'\href{https://hansriess.com/paper/a-paper/}', entry)
        self.assertNotIn(ref.pdf_file.url, entry)

    def test_slug_address_redirects_to_the_file(self):
        ref = self._paper(slug="a-paper")
        response = self.client.get(reverse('paper_redirect', args=["a-paper"]))
        self.assertRedirects(response, ref.pdf_file.url, fetch_redirect_response=False)

    def test_paper_without_slug_falls_back_to_the_file_url(self):
        ref = self._paper(slug=None)
        entry = cv_builder.format_reference(ref, self.profile)
        self.assertIn(r'\href{%s}' % ref.pdf_file.url, entry)

    def test_profile_without_website_falls_back_to_the_file_url(self):
        self.profile.website = ""
        ref = self._paper(slug="a-paper")
        entry = cv_builder.format_reference(ref, self.profile)
        self.assertIn(r'\href{%s}' % ref.pdf_file.url, entry)

    def test_external_link_still_wins_over_an_upload(self):
        ref = self._paper(slug="a-paper", doi="10.1000/xyz")
        entry = cv_builder.format_reference(ref, self.profile)
        self.assertIn(r'\href{https://doi.org/10.1000/xyz}', entry)
        self.assertNotIn("/paper/a-paper/", entry)

    def test_poster_links_to_its_slug_address(self):
        talk = Talk.objects.create(title="A poster", venue="V", talk_type='poster',
                                   date=datetime.date(2025, 1, 1), slug="a-poster",
                                   poster='talks/posters/a-poster.pdf')
        entry = cv_builder.format_talk(talk, self.profile)
        self.assertIn(r'\href{https://hansriess.com/talk/a-poster/poster/}', entry)
        self.assertNotIn(talk.poster.url, entry)

    def _talk(self, **fields):
        defaults = dict(title="A talk", venue="V", talk_type='seminar',
                        date=datetime.date(2025, 1, 1), slug="a-talk")
        defaults.update(fields)
        return Talk.objects.create(**defaults)

    def test_slides_link_to_their_slug_address(self):
        talk = self._talk(slides='talks/slides/a-talk.pdf')
        entry = cv_builder.format_talk(talk, self.profile)
        self.assertIn(r'\href{https://hansriess.com/talk/a-talk/slides/}', entry)
        self.assertNotIn(talk.slides.url, entry)

    def test_slides_address_redirects_to_the_file(self):
        talk = self._talk(slides='talks/slides/a-talk.pdf')
        response = self.client.get(reverse('slide_redirect', args=["a-talk"]))
        self.assertRedirects(response, talk.slides.url, fetch_redirect_response=False)

    def test_slides_without_slug_fall_back_to_the_file_url(self):
        talk = self._talk(slug=None, slides='talks/slides/a-talk.pdf')
        entry = cv_builder.format_talk(talk, self.profile)
        self.assertIn(r'\href{%s}' % talk.slides.url, entry)

    def test_slides_take_the_place_of_the_event_page(self):
        talk = self._talk(slides='talks/slides/a-talk.pdf', event_url="https://event.example.org/")
        entry = cv_builder.format_talk(talk, self.profile)
        self.assertIn("/talk/a-talk/slides/", entry)
        self.assertNotIn("event.example.org", entry)

    def test_poster_takes_the_place_of_slides(self):
        talk = self._talk(talk_type='poster', slides='talks/slides/a-talk.pdf',
                          poster='talks/posters/a-talk.pdf')
        entry = cv_builder.format_talk(talk, self.profile)
        self.assertIn("/talk/a-talk/poster/", entry)
        self.assertNotIn("/slides/", entry)

    def test_talk_without_uploads_links_its_event_page(self):
        talk = self._talk(event_url="https://event.example.org/")
        entry = cv_builder.format_talk(talk, self.profile)
        self.assertIn(r'\href{https://event.example.org/}', entry)


class PaperSlidesTests(TestCase):
    """A paper can carry its own slides, with no talk entry. They are served at
    /paper/<slug>/slides/ but are not yet shown on the CV or the home page."""

    def setUp(self):
        self.profile = Profile.objects.create(name="Hans Riess", website="https://hansriess.com/")

    def _paper(self, **fields):
        defaults = dict(title="A paper", authors="H. Riess", year=2025,
                        medium='conference_proceedings', journal="CDC",
                        slug="a-paper", slides='references/slides/a-paper.pdf')
        defaults.update(fields)
        return Reference.objects.create(**defaults)

    def test_slides_address_redirects_to_the_file(self):
        ref = self._paper()
        response = self.client.get(reverse('paper_slides_redirect', args=["a-paper"]))
        self.assertRedirects(response, ref.slides.url, fetch_redirect_response=False)

    def test_paper_without_slides_is_not_found(self):
        self._paper(slides='')
        response = self.client.get(reverse('paper_slides_redirect', args=["a-paper"]))
        self.assertEqual(response.status_code, 404)

    def test_slides_do_not_change_the_paper_address(self):
        ref = self._paper(pdf_file='references/papers/a-paper.pdf')
        response = self.client.get(reverse('paper_redirect', args=["a-paper"]))
        self.assertRedirects(response, ref.pdf_file.url, fetch_redirect_response=False)

    def test_slides_are_not_cited_on_the_cv(self):
        ref = self._paper()
        entry = cv_builder.format_reference(ref, self.profile)
        self.assertNotIn("/slides/", entry)
        self.assertNotIn(ref.slides.url, entry)


class SiteDataTests(TestCase):
    """/sitedata/data.json mirrors the public CV and leaks nothing it hides."""

    def setUp(self):
        self.profile = Profile.objects.create(name="Hans Riess, Ph.D.",
                                              website="https://hansriess.com",
                                              email="hans@example.com")
        self.url = reverse('site_data')

    def _data(self):
        response = self.client.get(self.url)
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response['Content-Type'].startswith('application/json'))
        return response.json()

    def test_serves_json_with_self_links(self):
        data = self._data()
        self.assertEqual(data['profile']['name'], "Hans Riess")
        self.assertEqual(data['about']['source'], "https://hansriess.com/sitedata/data.json")
        self.assertEqual(data['about']['cv_pdf'], "https://hansriess.com/cv/")

    def test_no_profile_is_a_404(self):
        self.profile.delete()
        self.assertEqual(self.client.get(self.url).status_code, 404)

    def test_numbers_match_the_cv(self):
        for year in (2022, 2024):
            Reference.objects.create(title="Paper %d" % year, authors="H. Riess", year=year,
                                     medium='journal_article', journal="TAC")
        Grant.objects.create(title="SEAMAN", funding_agency="DARPA", role='pi', amount=180687)
        data = self._data()
        tex = cv_builder.build_document(self.profile)
        for entry in data['publications']:
            self.assertIn(r'\cvcite{%s}{\textbf{H. Riess}, ``%s' % (entry['cv_number'],
                                                                     entry['title']), tex)
        grant = data['sponsored_research']['funded_projects'][0]
        self.assertEqual((grant['cv_number'], grant['amount']), ("G1", 180687))

    def test_cross_references_resolve_to_title_and_number(self):
        Reference.objects.create(title="A paper", authors="H. Riess", year=2024,
                                 medium='journal_article', journal="TAC",
                                 cv_ref_slug="a-paper")
        self.profile.research_program = "See [[ref:a-paper]].\n\nSecond   paragraph."
        self.profile.save()
        program = self._data()['sponsored_research']['research_program']
        self.assertEqual(program, "See \u201cA paper\u201d [J1].\n\nSecond paragraph.")

    def test_hidden_references_stay_hidden(self):
        Reference.objects.create(title="Conference submission", authors="H. Riess",
                                 year=2027, medium='conference_proceedings',
                                 status='in_review', journal="CDC")
        Reference.objects.create(title="Rejected paper", authors="H. Riess", year=2024,
                                 medium='journal_article', status='rejected', journal="TAC")
        self.assertNotIn('publications', self._data())

    def test_a_rejected_preprint_never_names_the_venue(self):
        self.profile.cv_show_all_references = True
        self.profile.save()
        Reference.objects.create(title="Lattice diffusion", authors="H. Riess", year=2024,
                                 medium='preprint', status='rejected', journal="Proc. ICASSP",
                                 arxiv_id="2401.00001")
        response = self.client.get(self.url)
        self.assertNotIn("ICASSP", response.content.decode())
        entry = response.json()['publications'][0]
        self.assertEqual((entry['status'], entry['arxiv_id']), ("preprint", "2401.00001"))

    def test_protected_grants_keep_their_password_and_description_private(self):
        Grant.objects.create(title="Open", funding_agency="NSF", role='pi', slug="open",
                             description="<p>Public <b>overview</b>.</p>")
        Grant.objects.create(title="Closed", funding_agency="DARPA", role='pi', slug="closed",
                             description="Secret overview.", password_protected=True,
                             password="hunter2")
        body = self.client.get(self.url).content.decode()
        self.assertNotIn("hunter2", body)
        self.assertNotIn("Secret overview", body)
        projects = {g['title']: g for g in
                    self._data()['sponsored_research']['funded_projects']}
        self.assertEqual(projects['Open']['description'], "Public overview.")
        self.assertNotIn('description', projects['Closed'])

    def test_a_talk_on_a_listed_paper_is_noted_on_the_paper(self):
        paper = Reference.objects.create(
            title="Quantale-enriched co-design", authors="H. Riess", year=2026,
            medium='conference_proceedings', refereed=True, journal="Proc. CDC")
        Talk.objects.create(title="Quantale-enriched co-design", venue="CDC",
                            talk_type='conference', proceedings=True,
                            date=datetime.date(2026, 12, 1), reference=paper)
        data = self._data()
        self.assertNotIn('presentations', data)
        self.assertEqual(data['publications'][0]['presented_at'],
                         [{'venue': "CDC", 'date': "2026-12-01"}])

    def test_command_writes_the_same_data(self):
        Reference.objects.create(title="A paper", authors="H. Riess", year=2024,
                                 medium='journal_article', journal="TAC")
        path = os.path.join(tempfile.mkdtemp(), 'data.json')
        self.addCleanup(shutil.rmtree, os.path.dirname(path))
        call_command('export_site_data', output=path, stdout=StringIO())
        with open(path, encoding='utf-8') as exported:
            written = json.load(exported)
        served = self._data()
        for data in (written, served):
            data['about'].pop('generated_at')
        self.assertEqual(written, served)


class CvDownloadTests(TestCase):
    """/cv/ rebuilds on demand, is served from this site, and honours the custom override."""

    def setUp(self):
        self.profile = Profile.objects.create(name="Hans Riess")
        self.url = reverse('cv_redirect')

    def _fake_build(self, *args, **kwargs):
        """Stand in for the management command so the tests need no LaTeX."""
        self.profile.refresh_from_db()
        self.profile.cv.save('cv.pdf', ContentFile(b'%PDF-1.4 generated'), save=True)

    def _body(self, response):
        return b''.join(response.streaming_content)

    def test_regenerates_before_serving(self):
        with mock.patch('academic.views.call_command', side_effect=self._fake_build) as build:
            response = self.client.get(self.url)
        build.assert_called_once_with('generate_cv')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self._body(response), b'%PDF-1.4 generated')

    def test_served_inline_from_this_site_and_not_cacheable(self):
        """No redirect to the storage URL: the visitor stays on /cv/."""
        with mock.patch('academic.views.call_command', side_effect=self._fake_build):
            response = self.client.get(self.url)
        self.assertNotIn('Location', response)
        self.assertEqual(response['Content-Type'], 'application/pdf')
        self.assertTrue(response['Content-Disposition'].startswith('inline'))
        self.assertIn('no-store', response['Cache-Control'])

    def test_a_build_failure_still_serves_the_stored_copy(self):
        self.profile.cv.save('cv.pdf', ContentFile(b'%PDF-1.4 stale'), save=True)
        with mock.patch('academic.views.call_command', side_effect=OSError("pdflatex exploded")):
            # assertLogs both asserts the failure was logged and keeps the
            # expected traceback out of the test output.
            with self.assertLogs('academic.views', level='ERROR'):
                response = self.client.get(self.url)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self._body(response), b'%PDF-1.4 stale')

    def test_custom_cv_is_served_and_never_regenerated_over(self):
        self.profile.custom_cv.save('mine.pdf', ContentFile(b'%PDF-1.4 custom'), save=True)
        self.profile.use_custom_cv = True
        self.profile.save()
        with mock.patch('academic.views.call_command') as build:
            response = self.client.get(self.url)
        build.assert_not_called()
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self._body(response), b'%PDF-1.4 custom')

    def test_no_cv_at_all_is_a_404(self):
        self.profile.use_custom_cv = True
        self.profile.save()
        response = self.client.get(self.url)
        self.assertEqual(response.status_code, 404)


class CvTexTests(TestCase):
    """/cv/tex/ shows the CV's LaTeX source as one file, in the browser."""

    def setUp(self):
        self.profile = Profile.objects.create(name="Hans Riess")
        self.url = reverse('cv_tex')

    def test_served_as_plain_text_and_not_cacheable(self):
        response = self.client.get(self.url)
        self.assertEqual(self.url, '/cv/tex/')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response['Content-Type'], 'text/plain; charset=utf-8')
        self.assertTrue(response['Content-Disposition'].startswith('inline'))
        self.assertIn('no-store', response['Cache-Control'])

    def test_is_the_self_contained_document(self):
        body = self.client.get(self.url).content.decode('utf-8')
        self.assertTrue(body.lstrip('% \n').startswith('Curriculum Vitae of Hans Riess'))
        self.assertIn(r'\documentclass[11pt]{article}', body)
        self.assertIn(r'\newcommand{\cventry}', body)
        self.assertNotIn(r'\usepackage{academic-cv}', body)
        self.assertTrue(body.rstrip().endswith(r'\end{document}'))

    def test_no_source_when_a_custom_cv_is_served(self):
        self.profile.use_custom_cv = True
        self.profile.save()
        self.assertEqual(self.client.get(self.url).status_code, 404)

    def test_no_profile_is_a_404(self):
        self.profile.delete()
        self.assertEqual(self.client.get(self.url).status_code, 404)


class GenerateCvCommandTests(TestCase):
    """A failed build raises, so /cv/ can tell its stored copy is stale."""

    def _run(self):
        call_command('generate_cv', stdout=StringIO(), stderr=StringIO())

    def test_no_profile_raises(self):
        with self.assertRaises(CommandError):
            self._run()

    def test_a_latex_failure_raises_and_keeps_the_old_copy(self):
        profile = Profile.objects.create(name="Hans Riess")
        profile.cv.save('cv.pdf', ContentFile(b'%PDF-1.4 old'), save=True)
        built_in = []

        def fail(command, tex_path, temp_dir):
            built_in.append(temp_dir)
            return False

        with mock.patch('academic.management.commands.generate_cv.Command._compile',
                        autospec=True, side_effect=fail):
            with self.assertRaises(CommandError):
                self._run()
        profile.refresh_from_db()
        with profile.cv.open('rb') as stored:
            self.assertEqual(stored.read(), b'%PDF-1.4 old')
        # The build directory is private to the run and removed afterwards.
        self.assertFalse(os.path.exists(built_in[0]))
        profile.cv.delete(save=False)


class CvButtonTests(TestCase):
    """The button no longer depends on a placeholder file being uploaded."""

    def setUp(self):
        self.profile = Profile.objects.create(name="Hans Riess")

    def test_shown_with_no_stored_file(self):
        self.assertTrue(self.profile.show_cv_button())

    def test_hidden_when_explicitly_turned_off(self):
        self.profile.cv_button = False
        self.assertFalse(self.profile.show_cv_button())

    def test_custom_mode_needs_an_uploaded_file(self):
        self.profile.use_custom_cv = True
        self.assertFalse(self.profile.show_cv_button())


class MigrationStateTests(TestCase):
    """The models and the migrations must not drift apart."""

    def test_no_migrations_are_missing(self):
        try:
            call_command('makemigrations', 'academic', check=True, dry_run=True,
                         stdout=StringIO(), stderr=StringIO())
        except SystemExit:
            self.fail("Model changes are not captured in a migration; "
                      "run manage.py makemigrations academic.")
        except CommandError as exc:
            self.fail(f"makemigrations --check failed: {exc}")


class EntryEmphasisTests(TestCase):
    """Every entry leads with its identifier in bold.

    Awards and technical reports already did; students and Section V entries did
    not, which read inconsistently against the rest of the document.
    """

    def setUp(self):
        self.profile = Profile.objects.create(name="Hans Riess")

    def test_student_names_are_bold(self):
        Student.objects.create(name="Nivar Anwer", level='masters',
                               institution="Georgia Tech",
                               start_date=datetime.date(2026, 4, 1))
        tex = "\n".join(cv_builder.build_teaching_and_mentoring(self.profile))
        self.assertIn(r'\textbf{Nivar Anwer}', tex)

    def test_review_and_service_roles_are_bold(self):
        Review.objects.create(venue="Automatica", kind='journal_review', year=2026)
        Review.objects.create(venue="Compositionality", kind='editorial_board',
                              role="Associate Editor", year=2026)
        Service.objects.create(title="GRASP Seminar", role='organizer',
                               organization="Penn", service_type='seminar', year=2020)
        tex = "\n".join(cv_builder.build_service(self.profile))
        self.assertIn(r'\textbf{Reviewer}, Automatica', tex)
        self.assertIn(r'\textbf{Associate Editor}, Compositionality', tex)
        self.assertIn(r'\textbf{Organizer}, GRASP Seminar', tex)

    def test_awards_and_reports_keep_their_bold(self):
        Award.objects.create(title="Leggett Family Fellowship",
                             organization="Penn", year=2017)
        grant = Grant.objects.create(title="SEAMAN", funding_agency="DARPA", role='pi')
        TechReport.objects.create(grant=grant, title="Milestone 3",
                                  report_type='interim_report',
                                  date=datetime.date(2026, 5, 1))
        awards = "\n".join(cv_builder.build_awards())
        reports = "\n".join(cv_builder.build_technical_contributions())
        self.assertIn(r'\textbf{Leggett Family Fellowship}', awards)
        self.assertIn(r'\textbf{Milestone 3}', reports)


class LandingPageTestCase(TestCase):
    """Base for tests that render the landing page, which needs a headshot:
    `index.html` reaches for `{{ profile.headshot.url }}` unguarded, and
    `FieldFile.url` raises `ValueError` on an empty field -- something Django's
    template variable resolution does *not* swallow.
    """

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        # Otherwise every run drops another headshot into the developer's media/.
        media = tempfile.mkdtemp()
        cls.addClassCleanup(shutil.rmtree, media, ignore_errors=True)
        override = override_settings(MEDIA_ROOT=media)
        override.enable()
        cls.addClassCleanup(override.disable)

    def setUp(self):
        self.profile = Profile.objects.create(name="Hans Riess")
        self.profile.headshot.save('headshot.png', ContentFile(b'x'), save=True)


class LandingPageTests(LandingPageTestCase):
    """The CV tile and the sections the profile can switch off."""

    def test_cv_tile_leads_the_connect_icons(self):
        self.profile.email = 'someone@example.com'
        self.profile.github = 'https://github.com/example'
        self.profile.save()
        content = self.client.get(reverse('index')).content.decode()
        icons = content[content.index('class="connect-icons"'):]
        cv = icons.index('class="cv-tile"')
        self.assertLess(cv, icons.index('aria-label="Email"'))
        self.assertLess(cv, icons.index('aria-label="GitHub"'))

    def test_cv_tile_opens_in_a_new_tab(self):
        response = self.client.get(reverse('index'))
        self.assertContains(
            response,
            f'href="{reverse("cv_redirect")}" class="cv-tile" target="_blank" rel="noopener"')

    def test_cv_tile_hidden_when_the_button_is_off(self):
        self.profile.cv_button = False
        self.profile.save()
        response = self.client.get(reverse('index'))
        self.assertNotContains(response, 'cv-tile')

    def test_tex_tile_follows_the_cv_tile(self):
        content = self.client.get(reverse('index')).content.decode()
        icons = content[content.index('class="connect-icons"'):]
        self.assertLess(icons.index('class="cv-tile"'), icons.index('class="tex-tile"'))
        self.assertIn(
            f'href="{reverse("collab_redirect")}" class="tex-tile" target="_blank" rel="noopener"',
            icons)

    def test_poster_tile_follows_the_tex_tile(self):
        self.profile.email = 'someone@example.com'
        self.profile.save()
        content = self.client.get(reverse('index')).content.decode()
        icons = content[content.index('class="connect-icons"'):]
        poster = icons.index('class="poster-tile"')
        self.assertLess(icons.index('class="tex-tile"'), poster)
        self.assertLess(poster, icons.index('aria-label="Email"'))

    def test_poster_tile_opens_the_poster_in_a_new_tab(self):
        response = self.client.get(reverse('index'))
        self.assertContains(
            response,
            'href="/poster/" class="poster-tile" target="_blank" rel="noopener" aria-label="Poster"')
        # The address is written out in the template, so check that it is served.
        self.assertEqual(self.client.get('/poster/').status_code, 200)

    def test_poster_tile_hidden_when_switched_off(self):
        self.profile.show_poster = False
        self.profile.save()
        response = self.client.get(reverse('index'))
        self.assertNotContains(response, 'poster-tile')

    def test_collab_redirects_to_the_collaboration_server(self):
        self.assertEqual(reverse('collab_redirect'), '/collab/')
        response = self.client.get('/collab/')
        self.assertRedirects(
            response, 'https://hans.tigris-pythagorean.ts.net',
            fetch_redirect_response=False)

    def test_projects_shown_by_default(self):
        response = self.client.get(reverse('index'))
        self.assertContains(response, 'id="projects"')

    def test_projects_hidden_when_switched_off(self):
        self.profile.show_projects = False
        self.profile.save()
        response = self.client.get(reverse('index'))
        self.assertNotContains(response, 'id="projects"')


class SheafDemoTests(LandingPageTestCase):
    """The coordination sheaf demo's markup, assets and standalone page."""

    def test_launcher_sits_beside_the_cv_button(self):
        response = self.client.get(reverse('index'))
        self.assertContains(response, 'id="sheaf-demo-open"')
        self.assertContains(response, 'href="#sheaf-demo"')

    def test_demo_assets_carry_a_cache_buster(self):
        """S3 serves these with max-age=86400 and does not hash filenames, so an
        edited asset without a fresh token is invisible for a day."""
        response = self.client.get(reverse('index'))
        content = response.content.decode()
        self.assertIn(f'js/sheaf-demo.js?v={views.DEMO_ASSET_VERSION}', content)
        self.assertIn(f'css/sheaf-demo.css?v={views.DEMO_ASSET_VERSION}', content)

    def test_the_panel_stays_outside_the_page_wrapper(self):
        """`#page-wrapper` opens before the header and closes right after the
        title section, with a second closing div after the footer. The panel is
        `position: fixed`, so it only escapes that tangle by being a direct child
        of <body>; tidying it back inside would put it in a containing block."""
        content = self.client.get(reverse('index')).content.decode()
        self.assertGreater(content.index('id="sheaf-demo"'), content.index('id="footer"'))

    def test_static_assets_are_findable(self):
        """Catches a typo'd path or a file left out of a commit, which would
        otherwise surface only as a 404 in production."""
        self.assertIsNotNone(finders.find('js/sheaf-demo.js'))
        self.assertIsNotNone(finders.find('css/sheaf-demo.css'))

    def test_standalone_page_renders(self):
        response = self.client.get(reverse('demo'))
        self.assertContains(response, 'data-sheaf="view"')
        self.assertContains(response, 'sheaf-demo--page')

    def test_standalone_page_needs_no_database(self):
        """The demo is entirely client-side, so it should cost no query and keep
        working if the database is unreachable."""
        with self.assertNumQueries(0):
            self.client.get(reverse('demo'))

    def test_slugged_standalone_page_renders_the_same_demo(self):
        """/demo/coordination-sheaf/ is the explicit form of the /demo/ shorthand."""
        response = self.client.get(reverse('demo_slug', args=['coordination-sheaf']))
        self.assertContains(response, 'data-sheaf="view"')
        self.assertContains(response, 'sheaf-demo--page')

    def test_slugged_standalone_page_needs_no_database(self):
        """The slug is resolved against a static registry, not the Demo model, so
        this keeps the same zero-query guarantee as the unslugged /demo/."""
        with self.assertNumQueries(0):
            self.client.get(reverse('demo_slug', args=['coordination-sheaf']))

    def test_unknown_demo_slug_404s(self):
        response = self.client.get(reverse('demo_slug', args=['no-such-demo']))
        self.assertEqual(response.status_code, 404)

    def test_overlay_starts_inert(self):
        """Until it is opened the panel must stay out of the tab order and the
        accessibility tree."""
        response = self.client.get(reverse('index'))
        self.assertContains(response, 'inert')
        self.assertContains(response, 'aria-expanded="false"')

    def test_teaser_uses_the_demo_record_copy(self):
        """The landing page's title/blurb/note come from the Demo row, not from
        markup baked into the template."""
        demo = Demo.objects.get(slug='coordination-sheaf')
        demo.title = 'Custom Demo Title'
        demo.blurb = 'Custom blurb text.'
        demo.save()
        response = self.client.get(reverse('index'))
        self.assertContains(response, 'Custom Demo Title')
        self.assertContains(response, 'Custom blurb text.')

    def test_switching_the_demo_off_hides_the_teaser(self):
        """Toggling Demo.is_active off in the admin removes the launcher (and
        the panel it would open) from the landing page entirely."""
        Demo.objects.filter(slug='coordination-sheaf').update(is_active=False)
        response = self.client.get(reverse('index'))
        self.assertNotContains(response, 'id="sheaf-demo-open"')


class PosterPageTests(SimpleTestCase):
    """The interactive poster at /poster/ is a folder of plain files under public/,
    served by WhiteNoise rather than by a view, so nothing here touches the database.
    """

    def get(self, path):
        response = self.client.get(path)
        self.addCleanup(response.close)
        return response

    def body(self, response):
        return b''.join(response.streaming_content).decode('utf-8')

    def test_poster_is_served_at_slash_poster(self):
        response = self.get('/poster/')
        self.assertEqual(response.status_code, 200)
        self.assertIn('text/html', response['Content-Type'])
        self.assertIn('<div id="stage">', self.body(response))

    def test_address_without_the_slash_redirects(self):
        response = self.get('/poster')
        self.assertEqual(response.status_code, 302)
        # WhiteNoise answers with a relative address
        self.assertEqual(urljoin('http://testserver/poster', response['Location']),
                         'http://testserver/poster/')

    def test_every_file_the_page_names_is_served(self):
        """Scripts, styles and images in the page, and the fonts and background in its
        style sheet: a file missing from the copy would otherwise only show as a blank
        or misdrawn poster."""
        page = self.body(self.get('/poster/'))
        names = set(re.findall(r'(?:src|href)="([^"#:]+)"', page))
        self.assertIn('js/stage.js', names)
        self.assertIn('poster.css', names)
        css = self.body(self.get('/poster/poster.css'))
        names |= set(re.findall(r'url\("([^"#:]+)"\)', css))
        self.assertTrue(any(name.endswith('.woff2') for name in names))
        for name in sorted(names):
            with self.subTest(file=name):
                self.assertEqual(self.get('/poster/' + name).status_code, 200)

    def test_poster_folder_holds_no_build_tools(self):
        """Only what a browser needs is published; the poster's own tooling stays in
        the repository it is developed in."""
        root = os.path.join(settings.WHITENOISE_ROOT, 'poster')
        for folder, _, files in os.walk(root):
            self.assertNotIn('node_modules', folder)
            for name in files:
                self.assertFalse(name.endswith(('.cjs', '.md', '.json', '.lock')), name)


TOKEN = 'test-token-not-a-secret'


@mock.patch.dict(os.environ, {'CV_API_TOKEN': TOKEN})
class CVApiTests(TestCase):
    """The token-protected JSON API for correcting CV entries (academic/api.py)."""

    def setUp(self):
        self.profile = Profile.objects.create(name="Hans Riess")
        self.talk = Talk.objects.create(
            title="Towards categorical diffusion",
            venue="Toposes in Mondovi, Grothendieck Institute",
            talk_type='workshop', invited=True, date=datetime.date(2024, 9, 1))
        self.grant = Grant.objects.create(title="SEAMAN", funding_agency="DARPA",
                                          password="hunter2")
        self.auth = {'HTTP_AUTHORIZATION': 'Bearer %s' % TOKEN}

    def patch(self, url, body, **extra):
        return self.client.patch(url, json.dumps(body), content_type='application/json',
                                 **{**self.auth, **extra})

    def item_url(self, model, obj):
        return reverse('cv_api_item', args=[model, obj.pk])

    def test_off_without_a_configured_token(self):
        with mock.patch.dict(os.environ, {'CV_API_TOKEN': ''}):
            response = self.client.get(reverse('cv_api_index'), **self.auth)
        self.assertEqual(response.status_code, 404)

    def test_rejects_a_missing_or_wrong_token(self):
        url = self.item_url('talk', self.talk)
        self.assertEqual(self.client.get(url).status_code, 401)
        self.assertEqual(self.client.get(url, HTTP_AUTHORIZATION='Bearer nope').status_code, 401)
        response = self.client.patch(url, json.dumps({'venue': 'x'}),
                                     content_type='application/json')
        self.assertEqual(response.status_code, 401)
        self.talk.refresh_from_db()
        self.assertEqual(self.talk.venue, "Toposes in Mondovi, Grothendieck Institute")

    def test_patch_changes_a_field_and_records_admin_history(self):
        from django.contrib.admin.models import LogEntry
        response = self.patch(self.item_url('talk', self.talk),
                              {'note': 'Invited by L. Lafforgue.'})
        self.assertEqual(response.status_code, 200, response.content)
        data = response.json()
        self.assertTrue(data['saved'])
        self.assertEqual(data['changes'], {'note': {'from': '', 'to': 'Invited by L. Lafforgue.'}})
        self.talk.refresh_from_db()
        self.assertEqual(self.talk.note, 'Invited by L. Lafforgue.')
        entry = LogEntry.objects.get(object_id=str(self.talk.pk))
        self.assertEqual(entry.user.username, 'cv-api')
        self.assertFalse(entry.user.has_usable_password())

    def test_dry_run_saves_nothing(self):
        url = self.item_url('talk', self.talk) + '?dry_run=1'
        data = self.patch(url, {'venue': 'Toposes in Mondovì'}).json()
        self.assertFalse(data['saved'])
        self.assertIn('venue', data['changes'])
        self.talk.refresh_from_db()
        self.assertEqual(self.talk.venue, "Toposes in Mondovi, Grothendieck Institute")

    def test_rejects_fields_it_does_not_expose(self):
        for body in ({'password': 'x'}, {'created_at': '2020-01-01'}, {'slides': 'a.pdf'},
                     {'reference': 1}, {'id': 99}, {'no_such_field': 1}):
            response = self.patch(self.item_url('talk', self.talk), body)
            self.assertEqual(response.status_code, 400, body)
        response = self.patch(self.item_url('grant', self.grant), {'password': 'x'})
        self.assertEqual(response.status_code, 400)
        self.grant.refresh_from_db()
        self.assertEqual(self.grant.password, 'hunter2')

    def test_never_shows_a_grant_password(self):
        response = self.client.get(self.item_url('grant', self.grant), **self.auth)
        self.assertEqual(response.status_code, 200)
        self.assertNotIn('password', response.json())
        self.assertNotIn('hunter2', response.content.decode())

    def test_invalid_values_fail_validation(self):
        response = self.patch(self.item_url('talk', self.talk), {'venue': ''})
        self.assertEqual(response.status_code, 400)
        response = self.patch(self.item_url('talk', self.talk), {'date': 'not a date'})
        self.assertEqual(response.status_code, 400)

    def test_no_create_or_delete(self):
        url = self.item_url('talk', self.talk)
        self.assertEqual(self.client.delete(url, **self.auth).status_code, 405)
        response = self.client.post(reverse('cv_api_collection', args=['talk']), {}, **self.auth)
        self.assertEqual(response.status_code, 405)
        self.assertTrue(Talk.objects.filter(pk=self.talk.pk).exists())

    def test_unknown_model_is_404(self):
        response = self.client.get(reverse('cv_api_collection', args=['user']), **self.auth)
        self.assertEqual(response.status_code, 404)

    def test_search_finds_rows_by_text(self):
        url = reverse('cv_api_collection', args=['talk'])
        rows = self.client.get(url, {'q': 'mondovi'}, **self.auth).json()['rows']
        self.assertEqual([row['id'] for row in rows], [self.talk.pk])
        rows = self.client.get(url, {'q': 'nowhere'}, **self.auth).json()['rows']
        self.assertEqual(rows, [])

    def test_lookup_matches_the_cv_numbering(self):
        tags = {number: key for key, number in site_data_number_map(self.profile).items()}
        self.assertIn((Talk, self.talk.pk), tags.values())
        tag = next(number for number, key in tags.items() if key == (Talk, self.talk.pk))
        data = self.client.get(reverse('cv_api_lookup', args=[tag.lower()]), **self.auth).json()
        self.assertEqual((data['model'], data['id']), ('talk', self.talk.pk))
        response = self.client.get(reverse('cv_api_lookup', args=['T999']), **self.auth)
        self.assertEqual(response.status_code, 404)

    def test_index_lists_editable_fields(self):
        data = self.client.get(reverse('cv_api_index'), **self.auth).json()
        self.assertIn('note', data['models']['talk'])
        self.assertNotIn('password', data['models']['grant'])
        self.assertNotIn('slides', data['models']['talk'])


def site_data_number_map(profile):
    from academic.site_data import cv_number_map
    return cv_number_map(profile)
