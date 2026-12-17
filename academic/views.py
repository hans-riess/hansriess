from django.shortcuts import render, redirect, get_object_or_404
from academic.models import Profile, Reference, Talk, Grant, Course, Service, Education, Experience,Quote,Figure, Demo
from django.http import FileResponse, HttpResponse, Http404, JsonResponse
from django.core.management import call_command
from django.conf import settings
from academic.cv_builder import build_document
from academic.site_data import build_site_data
import logging
import os

logger = logging.getLogger(__name__)

# Cache buster for the coordination sheaf demo's JavaScript and CSS.
#
# In production static files are served from S3 with CacheControl max-age=86400, and
# S3Boto3Storage does not hash filenames, so an edited asset would otherwise be shadowed by
# yesterday's copy in every browser that has already been here. Bump this in the same commit
# that touches static/js/sheaf-demo.js or static/css/sheaf-demo.css.
#
# Deliberately a constant rather than the files' mtime: on Heroku that is slug build time, so
# it would churn on every deploy and throw the cache away for no reason.
DEMO_ASSET_VERSION = "9"


# Which standalone demo page a slug renders, and the assets/template it needs.
#
# Deliberately a plain dict rather than the Demo model: the standalone page's whole
# point is to render with zero database queries (see demo_view below), so what URL
# maps to what demo template has to be known without touching the database. The Demo
# model still exists per slug and controls whether the landing page teases it, but it
# does not drive which code runs -- that only happens for slugs registered here.
DEMO_REGISTRY = {
    'coordination-sheaf': {
        'title': 'Coordination Sheaf',
        'description': (
            "An interactive coordination sheaf: a formation holds station around a "
            "target while only some agents observe it, and those that do read a "
            "single scalar each."
        ),
        'panel_template': '_sheaf_demo_panel.html',
        'js': 'js/sheaf-demo.js',
        'css': 'css/sheaf-demo.css',
    },
}


def _demo_context():
    """Everything a template needs to reference the demo's static assets."""
    return {'demo_asset_version': DEMO_ASSET_VERSION}


# Create your views here.
def index(request):
    profile = Profile.objects.first()
    journal_articles = Reference.objects.filter(medium='journal_article')
    conference_proceedings = Reference.objects.filter(medium='conference_proceedings')
    book_chapters = Reference.objects.filter(medium='book_chapter')
    books = Reference.objects.filter(medium='book')
    preprints = Reference.objects.filter(medium='preprint')
    theses = Reference.objects.filter(medium='thesis')
    other = Reference.objects.filter(medium='other')
    talks = Talk.objects.all()
    grants = Grant.objects.all()
    courses = Course.objects.all()
    service = Service.objects.all()
    education = Education.objects.all()
    experience = Experience.objects.all()
    quotes = Quote.objects.all()
    figures = Figure.objects.all()
    sheaf_demo = Demo.objects.filter(slug='coordination-sheaf', is_active=True).first()

    context = {
        'profile': profile,
        'journal_articles':journal_articles,
        'conference_proceedings':conference_proceedings,
        'book_chapters':book_chapters,
        'books':books,
        'preprints':preprints,
        'theses':theses,
        'other':other,
        'talks': talks,
        'grants': grants,
        'courses': courses,
        'service': service,
        'education': education,
        'experience': experience,
        'quotes':quotes,
        'figures':figures,
        'sheaf_demo': sheaf_demo,
    }
    context.update(_demo_context())

    # The {% static %} template tag will now automatically handle S3 URLs in production
    return render(request, 'index.html', context)


def demo_view(request, demo_slug='coordination-sheaf'):
    """
    A demo on a page of its own, keyed by slug.

    The landing page already opens the coordination sheaf demo as an overlay at
    /#sheaf-demo, but a plain URL is worth having on its own: it is what goes in a
    paper, a talk or a grant report, and it is a far easier thing to point a browser
    at while working on the demo than the homepage is. /demo/ with no slug keeps
    working as a shorthand for the coordination sheaf, the only demo there has ever
    been a page for.

    Entirely client-side, and deliberately touches no models: the page needs nothing
    from the database, so it costs no query and still renders if the database is
    unreachable. The slug is resolved against DEMO_REGISTRY, a plain dict, not the
    Demo model, to keep that guarantee.
    """
    demo = DEMO_REGISTRY.get(demo_slug)
    if demo is None:
        raise Http404("Demo not found.")

    context = _demo_context()
    context['demo'] = demo
    return render(request, 'demo.html', context)


def generate_cv_pdf(request):
    """
    Runs the command to generate and upload the CV, but does not redirect to
    the file's public URL to avoid serving potentially cached content.
    """
    # Run the management command to generate the CV
    call_command('generate_cv')
    
    # Intentionally return no content to avoid redirecting to potentially
    # stale cached files on S3.
    return HttpResponse(status=204)

# The collaboration server (a TeX editor on Hans's tailnet). /collab/ is the
# stable, shareable address for it; change the target here if it moves.
COLLAB_URL = 'https://hans.tigris-pythagorean.ts.net'


def collab_redirect(request):
    """Sends hansriess.com/collab on to the collaboration server."""
    return redirect(COLLAB_URL)


def cv_redirect(request):
    """
    Serves the profile's current CV at /cv/, giving it a stable, shareable
    URL (hansriess.com/cv) independent of the underlying storage URL.

    The CV is rebuilt from the database on the way through, so the download is
    always current without anyone having to remember to regenerate it. A custom
    uploaded CV is served as-is and is never regenerated over.
    """
    profile = Profile.objects.first()
    if not profile:
        raise Http404("CV not found.")

    if not profile.use_custom_cv:
        try:
            call_command('generate_cv')
        except Exception:
            # A LaTeX or storage failure should not take the download with it;
            # fall through and serve whichever copy is already stored.
            logger.exception("CV regeneration failed; serving the stored copy")
        profile.refresh_from_db()

    cv_file = profile.cv_file()
    if not cv_file:
        raise Http404("CV not found.")

    # Stream the PDF through this site rather than redirecting to storage, so
    # visitors stay on hansriess.com/cv/ instead of landing on a long S3 URL.
    # It is served inline so the browser opens it in its PDF viewer, and marked
    # uncacheable so a rebuilt CV is never shadowed by a stale copy.
    filename = f"{profile.name} CV.pdf" if profile.name else "CV.pdf"
    response = FileResponse(cv_file.open('rb'), content_type='application/pdf',
                            filename=filename)
    response['Cache-Control'] = 'no-store, no-cache, must-revalidate, max-age=0'
    response['Pragma'] = 'no-cache'
    return response

def cv_tex(request):
    """The LaTeX source of the CV at /cv/, as one self-contained file.

    The style file is inlined in the preamble, so running pdflatex twice on this
    file alone reproduces the PDF. Built on every request, like the PDF. It is
    shown as plain text so it opens in the browser; there is no source to show
    when an uploaded custom CV is being served instead.
    """
    profile = Profile.objects.first()
    if not profile or profile.use_custom_cv:
        raise Http404("No LaTeX source for this CV.")
    response = HttpResponse(build_document(profile), content_type='text/plain; charset=utf-8')
    response['Content-Disposition'] = 'inline; filename="cv.tex"'
    response['Cache-Control'] = 'no-store, no-cache, must-revalidate, max-age=0'
    return response

def site_data(request):
    """The CV as structured JSON, for people and AI tools; see academic/site_data.py.

    Built on every request, like the CV PDF, so it is never out of date.
    """
    profile = Profile.objects.first()
    if not profile:
        raise Http404("No profile found.")
    data = build_site_data(profile, base_url=request.build_absolute_uri('/'))
    response = JsonResponse(data, json_dumps_params={'indent': 2, 'ensure_ascii': False},
                            content_type='application/json; charset=utf-8')
    response['Cache-Control'] = 'no-cache'
    return response

def project_view(request, project_slug):
    grant = get_object_or_404(Grant, slug=project_slug)
    
    password_required = grant.password_protected and not request.session.get(f'grant_{grant.slug}_unlocked')
    error = None

    if password_required and request.method == 'POST':
        password = request.POST.get('password')
        if password == grant.password:
            request.session[f'grant_{grant.slug}_unlocked'] = True
            password_required = False
        else:
            error = 'Incorrect password'

    related_publications = grant.related_publications.all()
    # Assuming talks related to the grant will have the grant's title or part of it in their title
    related_talks = Talk.objects.filter(title__icontains=grant.title)
    milestones = grant.milestones.all()
    
    context = {
        'grant': grant,
        'related_publications': related_publications,
        'related_talks': related_talks,
        'milestones': milestones,
        'profile': Profile.objects.first(),
        'password_required': password_required,
        'error': error,
    }
    
    return render(request, 'project.html', context)

def paper_redirect(request, paper_slug):
    reference = get_object_or_404(Reference, slug=paper_slug)
    
    if reference.pdf_file:
        # This redirects the user directly to the S3 URL
        return redirect(reference.pdf_file.url)
    elif reference.url:
        # This redirects the user to the provided url link
        return redirect(reference.url)
        
    raise Http404("PDF not found for this reference.")

def paper_slides_redirect(request, paper_slug):
    reference = get_object_or_404(Reference, slug=paper_slug)

    if reference.slides:
        return redirect(reference.slides.url)
    raise Http404("Slides not found for this paper.")

def slide_redirect(request, talk_slug):
    talk = get_object_or_404(Talk, slug=talk_slug)
    
    if talk.slides:
        return redirect(talk.slides.url)
    raise Http404("Slides not found for this talk.")

def poster_redirect(request, talk_slug):
    talk = get_object_or_404(Talk, slug=talk_slug)
    
    if talk.poster:
        return redirect(talk.poster.url)
    raise Http404("Poster not found for this talk.")
