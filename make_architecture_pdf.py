from reportlab.lib.pagesizes import letter
from reportlab.lib.units import inch
from reportlab.lib import colors
from reportlab.pdfgen import canvas
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, PageBreak
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle

styles = getSampleStyleSheet()
title_style = ParagraphStyle('TitleX', parent=styles['Title'], fontSize=20, spaceAfter=4)
h2 = ParagraphStyle('H2X', parent=styles['Heading2'], spaceBefore=14, spaceAfter=6)
body = ParagraphStyle('BodyX', parent=styles['Normal'], fontSize=10, leading=14)
mono = ParagraphStyle('MonoX', parent=styles['Code'], fontSize=8, leading=11)

# ---------- Page 1: diagram drawn with canvas ----------
def draw_diagram(c, width, height):
    c.setFont('Helvetica-Bold', 16)
    c.drawString(0.6*inch, height - 0.7*inch, "Relay — System Architecture")
    c.setFont('Helvetica', 9)
    c.setFillColor(colors.grey)
    c.drawString(0.6*inch, height - 0.9*inch, "Server-relayed (SFU) real-time video support platform")
    c.setFillColor(colors.black)

    box_color = colors.HexColor('#eef2f6')
    border_color = colors.HexColor('#4a5568')
    accent = colors.HexColor('#d97706')

    def box(x, y, w, h, title, lines, fill=box_color):
        c.setFillColor(fill)
        c.setStrokeColor(border_color)
        c.roundRect(x, y, w, h, 6, fill=1, stroke=1)
        c.setFillColor(colors.black)
        c.setFont('Helvetica-Bold', 10)
        c.drawString(x + 8, y + h - 16, title)
        c.setFont('Helvetica', 8)
        for i, line in enumerate(lines):
            c.drawString(x + 8, y + h - 30 - i*12, line)

    top = height - 1.3*inch

    # Agent browser
    box(0.5*inch, top - 1.6*inch, 2.1*inch, 1.6*inch, "Agent Browser",
        ["call.html", "RTCPeerConnection #1", "(one PC -> server)", "mic / cam / screen"])

    # Customer browser
    box(5.4*inch, top - 1.6*inch, 2.1*inch, 1.6*inch, "Customer Browser",
        ["call.html (invite link)", "RTCPeerConnection #2", "(one PC -> server)", "mic / cam"])

    # Server box (large, center)
    server_x, server_y, server_w, server_h = 2.9*inch, top - 4.6*inch, 2.2*inch, 4.6*inch
    c.setFillColor(colors.HexColor('#fff7ed'))
    c.setStrokeColor(accent)
    c.roundRect(server_x, server_y, server_w, server_h, 8, fill=1, stroke=1)
    c.setFillColor(colors.black)
    c.setFont('Helvetica-Bold', 11)
    c.drawCentredString(server_x + server_w/2, server_y + server_h - 18, "Node.js Server")

    # Inner modules
    box(server_x + 0.15*inch, server_y + server_h - 1.0*inch, server_w - 0.3*inch, 0.7*inch,
        "Socket.IO Signaling", ["join, offer/answer,", "ICE, chat, controls"], fill=colors.white)

    box(server_x + 0.15*inch, server_y + server_h - 2.0*inch, server_w - 0.3*inch, 0.85*inch,
        "SFU (werift)", ["1 PC per participant", "relays audio/video", "RTP forwarding"], fill=colors.white)

    box(server_x + 0.15*inch, server_y + server_h - 3.0*inch, server_w - 0.3*inch, 0.85*inch,
        "Recorder", ["RTP -> IVF", "ffmpeg -> webm", "status: idle/recording/", "processing/ready"], fill=colors.white)

    box(server_x + 0.15*inch, server_y + 0.15*inch, server_w - 0.3*inch, 0.95*inch,
        "REST API + Store", ["Express routes", "JSON session DB", "chat, files, events", "/metrics"], fill=colors.white)

    # Admin dashboard box
    box(2.9*inch, top - 5.7*inch, 2.2*inch, 0.9*inch, "Admin Dashboard",
        ["admin.html", "live sessions, history,", "end session, metrics"])

    # Arrows
    c.setStrokeColor(border_color)
    c.setLineWidth(1.4)
    def arrow(x1, y1, x2, y2, label=None):
        c.line(x1, y1, x2, y2)
        # arrowhead
        import math
        ang = math.atan2(y2-y1, x2-x1)
        for da in (0.3, -0.3):
            c.line(x2, y2, x2 - 8*math.cos(ang-da), y2 - 8*math.sin(ang-da))
        if label:
            c.setFont('Helvetica', 7.5)
            c.drawCentredString((x1+x2)/2, (y1+y2)/2 + 6, label)

    mid_y = top - 0.8*inch
    arrow(2.6*inch, mid_y, server_x, mid_y, "WebSocket signaling")
    arrow(server_x + server_w, mid_y, 5.4*inch, mid_y, "WebSocket signaling")

    arrow(2.6*inch, mid_y - 0.3*inch, server_x, mid_y - 0.3*inch, "")
    arrow(server_x + server_w, mid_y - 0.3*inch, 5.4*inch, mid_y - 0.3*inch, "")
    c.setFont('Helvetica-Oblique', 7.5)
    c.drawCentredString((2.6*inch + server_x)/2, mid_y - 0.45*inch, "SRTP media (relayed)")
    c.drawCentredString((server_x+server_w + 5.4*inch)/2, mid_y - 0.45*inch, "SRTP media (relayed)")

    arrow(server_x + server_w/2, server_y, server_x + server_w/2, top - 5.7*inch + 0.9*inch, "HTTP")

    # Legend / notes
    c.setFont('Helvetica', 8)
    c.setFillColor(colors.grey)
    c.drawString(0.6*inch, 0.6*inch,
                  "No direct peer-to-peer connection: each browser holds exactly one RTCPeerConnection, to the server.")
    c.drawString(0.6*inch, 0.45*inch,
                  "The server relays (forwards) RTP packets between the two connections — a Selective Forwarding Unit (SFU).")


doc_elements = []

c = canvas.Canvas("/home/claude/videosupport/architecture.pdf", pagesize=letter)
w, h = letter
draw_diagram(c, w, h)
c.showPage()

# ---------- Page 2: written design notes ----------
c.setFont('Helvetica-Bold', 16)
c.drawString(0.6*inch, h - 0.8*inch, "Design Notes & Technology Choices")

text_y = h - 1.2*inch
c.setFont('Helvetica', 10)

sections = [
    ("Why a server-relayed SFU, not P2P", [
        "Each participant opens a single RTCPeerConnection to the Node.js server. The server,",
        "using werift (a pure JavaScript/WASM WebRTC stack with no native build dependencies),",
        "receives each side's audio/video tracks and forwards their RTP packets to the other",
        "participant's connection. This keeps all media on infrastructure the support team",
        "controls and satisfies the 'no third-party video API, no direct P2P' constraint.",
    ]),
    ("Signaling: Socket.IO", [
        "A single persistent WebSocket per browser carries session join/leave, SDP offer/answer",
        "exchange, ICE candidates, mute/video-toggle state, chat messages, file-share",
        "notifications, and recording controls. Using one channel for both signaling and",
        "application events keeps the client simple and avoids extra connections.",
    ]),
    ("Session lifecycle & persistence", [
        "An agent's POST to /api/sessions creates a session record with a unique ID and a",
        "one-time invite token. The customer's link embeds both. Joining validates the token",
        "and role; only one agent and one customer may hold a session's two slots at a time.",
        "All session metadata, join/leave/recording events, and chat messages are written to a",
        "JSON file store (server/db.js), queryable via REST for both the in-call history view",
        "and the admin dashboard. This module has a narrow interface and can be swapped for",
        "Postgres/Mongo without touching the rest of the server.",
    ]),
    ("Recording pipeline", [
        "When the agent starts a recording, the server taps the RTP stream of each",
        "participant's video track and writes VP8 payloads into an IVF container. On stop,",
        "ffmpeg muxes the captured track(s) into a single .webm file. Status transitions",
        "(recording -> processing -> ready) are broadcast to both participants and shown in",
        "the admin dashboard, with a direct download link once ready.",
    ]),
    ("Reconnect handling", [
        "On socket disconnect, the server starts a 25-second grace timer for that participant's",
        "role slot rather than immediately freeing it or notifying the other side. If the same",
        "role reconnects within the window (e.g. after a network blip or refresh), they resume",
        "the session silently. If the window expires, the slot is freed and a 'peer left'",
        "event is emitted.",
    ]),
    ("Access control", [
        "Customers join only via a session-specific invite link containing a one-time token;",
        "without a valid token, join-session is rejected. Recording start/stop and",
        "force-ending sessions from the admin dashboard are restricted to the agent role and",
        "admin endpoints respectively — the customer's client never exposes these controls.",
    ]),
    ("Observability", [
        "/metrics exposes active sessions, connected participants, total sessions, active",
        "recordings, and a running signaling-error counter in Prometheus text format, suitable",
        "for scraping by Prometheus/Grafana or similar tooling.",
    ]),
]

for title, lines in sections:
    c.setFont('Helvetica-Bold', 11)
    c.drawString(0.6*inch, text_y, title)
    text_y -= 16
    c.setFont('Helvetica', 9.5)
    for line in lines:
        c.drawString(0.7*inch, text_y, line)
        text_y -= 13
    text_y -= 8

c.showPage()
c.save()
print("done")
