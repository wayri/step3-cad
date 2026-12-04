"""Generate raster exports and vector engineering sheets."""
import base64
import binascii
from io import BytesIO

MAX_PDF_REQUEST_BYTES = 24 * 1024 * 1024
PNG_PREFIX = 'data:image/png;base64,'


def handle_pdf(body):
    from PIL import Image
    from reportlab.lib.utils import ImageReader
    from reportlab.pdfgen import canvas

    source = body.get('image') if isinstance(body, dict) else None
    if not isinstance(source, str) or not source.startswith(PNG_PREFIX):
        raise ValueError('A PNG data URL is required')
    if len(source) > MAX_PDF_REQUEST_BYTES:
        raise ValueError('PNG exceeds the export limit')

    try:
        png = BytesIO(base64.b64decode(source[len(PNG_PREFIX):], validate=True))
        with Image.open(png, formats=['PNG']) as image:
            width, height = image.size
            if width * height > 16_000_000:
                raise ValueError('PNG exceeds the pixel limit')
            rgba = image.convert('RGBA')
            flattened = Image.new('RGB', image.size, 'white')
            flattened.paste(rgba, mask=rgba.getchannel('A'))
    except (binascii.Error, OSError, SyntaxError, Image.DecompressionBombError) as error:
        raise ValueError('Invalid PNG image') from error

    scale = 841.89 / max(width, height)
    size = width * scale, height * scale
    output = BytesIO()
    pdf = canvas.Canvas(output, pagesize=size, pageCompression=1)
    pdf.setTitle('Raster drawing export')
    pdf.drawImage(ImageReader(flattened), 0, 0, *size)
    pdf.showPage()
    pdf.save()
    return output.getvalue()
def drawing_target(operations):
    """Return the sole drawing target; definitions live in the portable recipe."""
    from native_jobs import JobError
    drawings = [item for item in operations if item.get('op') == 'drawing']
    if not drawings:
        return None
    if len(drawings) != 1 or drawings[0].keys() != {'op', 'id'}:
        raise JobError(400, 'Save one drawing linked to a single solid body.')
    target = drawings[0]['id']
    if type(target) is not str or not target or len(target) > 64:
        raise JobError(400, 'Invalid drawing body reference.')
    return target


def vector_sheet_pdf(document_name, revision, drawing):
    """Lay out visible BRep edges and overall dimensions as PDF paths and text."""
    from reportlab.lib.pagesizes import A4, landscape
    from reportlab.lib.units import mm
    from reportlab.pdfgen import canvas

    output = BytesIO()
    page_width, page_height = landscape(A4)
    pdf = canvas.Canvas(output, pagesize=(page_width, page_height), pageCompression=1)
    pdf.setTitle(f'{document_name} - Drawing sheet')
    ink, accent = '#17293D', '#285F92'
    margin = 34
    pdf.setStrokeColor(accent)
    pdf.setFillColor(ink)
    pdf.setLineWidth(0.5)
    pdf.rect(margin, margin, page_width - 2 * margin, page_height - 2 * margin)

    def title(text, font, size, y):
        text = ' '.join(text.split())
        if pdf.stringWidth(text, font, size) > 550:
            while text and pdf.stringWidth(text + '...', font, size) > 550:
                text = text[:-1]
            text += '...'
        pdf.setFont(font, size)
        pdf.drawString(50, y, text)

    title(drawing['objectName'], 'Helvetica-Bold', 16, 535)
    title(document_name, 'Helvetica', 9, 518)
    pdf.drawRightString(page_width - 50, 535, f'MODEL REVISION {revision}')
    pdf.drawRightString(page_width - 50, 518, 'SHEET 1 OF 1')
    pdf.line(margin, 506, page_width - margin, 506)

    views = drawing['views']
    max_width = max(view['width'] for view in views)
    max_height = max(view['height'] for view in views)
    fit = min(292 / max_width, 137 / max_height) / mm
    ratio = next((item for item in (5, 2, 1, .5, .2, .1, .05, .02, .01) if item <= fit), fit)
    scale = ratio * mm
    scale_text = f'{ratio:g}:1' if ratio >= 1 else f'1:{1 / ratio:.5g}'
    pdf.line(margin, 72, page_width - margin, 72)
    pdf.setFont('Helvetica', 9)
    pdf.drawString(50, 55, 'ORTHOGRAPHIC  /  THIRD-ANGLE PROJECTION')
    pdf.drawRightString(page_width - 50, 55, f'SCALE {scale_text}   /   DIMENSIONS IN MILLIMETRES')

    def arrow(x, y, dx, dy):
        tip = pdf.beginPath()
        tip.moveTo(x, y)
        tip.lineTo(x + 4 * dx - 1.4 * dy, y + 4 * dy + 1.4 * dx)
        tip.lineTo(x + 4 * dx + 1.4 * dy, y + 4 * dy - 1.4 * dx)
        tip.close()
        pdf.drawPath(tip, fill=1, stroke=0)

    for view, (cx, cy) in zip(views, ((240, 197), (240, 397), (614, 197))):
        w, h = view['width'] * scale, view['height'] * scale
        x, y = cx - w / 2, cy - h / 2
        pdf.setStrokeColor(ink)
        pdf.setLineWidth(.75)
        pdf.setLineJoin(1)
        edges = pdf.beginPath()
        for line in view['lines']:
            first, *points = line
            edges.moveTo(x + first[0] * scale, y + first[1] * scale)
            for u, v in points:
                edges.lineTo(x + u * scale, y + v * scale)
        pdf.drawPath(edges)

        pdf.setStrokeColor(accent)
        pdf.setFillColor(accent)
        pdf.setLineWidth(.4)
        bottom, right = y - 15, x + w + 15
        pdf.lines([(x, y - 3, x, bottom - 3), (x + w, y - 3, x + w, bottom - 3),
                   (x, bottom, x + w, bottom), (x + w + 3, y, right + 3, y),
                   (x + w + 3, y + h, right + 3, y + h), (right, y, right, y + h)])
        for ax, ay, dx, dy in ((x, bottom, 1, 0), (x + w, bottom, -1, 0),
                              (right, y, 0, 1), (right, y + h, 0, -1)):
            if (w if dx else h) >= 9:
                arrow(ax, ay, dx, dy)
        pdf.setFont('Helvetica', 8.5)
        pdf.drawCentredString(cx, bottom - 12, f"{view['width']:.7g} mm")
        pdf.saveState()
        pdf.translate(right + 12, cy)
        pdf.rotate(90)
        pdf.drawCentredString(0, 0, f"{view['height']:.7g} mm")
        pdf.restoreState()
        pdf.setFillColor(ink)
        pdf.setFont('Helvetica-Bold', 10)
        pdf.drawCentredString(cx, cy - 106, view['name'].upper())

    pdf.showPage()
    pdf.save()
    return output.getvalue()

