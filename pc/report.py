"""Finished PDF reports, generated locally from a saved result and its chosen view."""

from io import BytesIO
from math import hypot
from pathlib import Path
from xml.sax.saxutils import escape

import reportlab
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (
    Image,
    KeepTogether,
    PageBreak,
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)

from .storage import display_name, read_json
from .structural_setup import prepared_fields, study_up_or_legacy
from .units import load_text

FONT_DIR = Path(reportlab.__file__).parent / "fonts"
pdfmetrics.registerFont(TTFont("Report", str(FONT_DIR / "Vera.ttf")))
pdfmetrics.registerFont(TTFont("ReportBold", str(FONT_DIR / "VeraBd.ttf")))
pdfmetrics.registerFontFamily("Report", normal="Report", bold="ReportBold")
INK = colors.HexColor("#172c3c")
MUTED = colors.HexColor("#526c7d")
TEAL = colors.HexColor("#1b7169")
STYLES = {
    "body": ParagraphStyle(
        "Body", fontName="Report", fontSize=9, leading=14, textColor=INK, spaceAfter=8
    ),
    "small": ParagraphStyle(
        "Small", fontName="Report", fontSize=7.5, leading=11, textColor=MUTED, spaceAfter=5
    ),
    "title": ParagraphStyle(
        "Title", fontName="ReportBold", fontSize=22, leading=28, textColor=INK, spaceAfter=10
    ),
    "heading": ParagraphStyle(
        "Heading",
        fontName="ReportBold",
        fontSize=13,
        leading=18,
        textColor=TEAL,
        spaceBefore=10,
        spaceAfter=9,
    ),
    "metric": ParagraphStyle(
        "Metric", fontName="ReportBold", fontSize=17, leading=23, textColor=INK, spaceAfter=4
    ),
}


def fmt(v):
    return "Not reported" if v is None else f"{v:.4g}" if isinstance(v, (float, int)) else str(v)


def text(value):
    # Use widely supported punctuation; the embedded font keeps the file portable.
    return escape(
        str(value).replace("−", "-").replace("→", "to").replace("²", "2").replace("³", "3")
    )


def p(value, style="body"):
    return Paragraph(text(value), STYLES[style])


def table(rows, widths=(175, 340)):
    cells = [[p(a, "small"), p(fmt(b), "small")] for a, b in rows]
    out = Table(cells, colWidths=widths, hAlign="LEFT")
    out.setStyle(
        TableStyle(
            [
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("BACKGROUND", (0, 0), (0, -1), colors.HexColor("#edf3f5")),
                ("LINEBELOW", (0, 0), (-1, -1), 0.35, colors.HexColor("#dae3e9")),
                ("LEFTPADDING", (0, 0), (-1, -1), 9),
                ("RIGHTPADDING", (0, 0), (-1, -1), 9),
                ("TOPPADDING", (0, 0), (-1, -1), 5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
            ]
        )
    )
    return out


def arrangement_evidence(summary):
    """Use saved quantities only, including reports for runs predating these cards."""
    for item in summary.get("prescribed_displacements") or []:
        angular = item.get("mode") == "angular"
        unit, effort = ("deg", "N mm") if angular else ("mm", "N")
        yield p(item["id"] + " - " + (item.get("name") or "Prescribed motion"), "heading")
        rows = [
            ("Motion / coupling", item["mode"].replace("_", " ") + " / " + item["coupling"]),
            ("Selected faces / nodes", f"{len(item.get('faces', []))} / {fmt(item.get('node_count'))}"),
            ("Requested [" + unit + "]", item.get("amount")),
            ("Achieved mean [" + unit + "]", item.get("achieved_displacement_mean_" + unit)),
            ("Applied effort [" + effort + "]", item.get("applied_effort")),
            ("Opposing reaction [" + effort + "]", item.get("opposing_reaction")),
        ]
        curve = item.get("curve") or []
        verified = item.get("coupling") != "rigid" or item.get("curve_basis")
        if len(curve) > 1 and verified:
            rows += [
                (f"Step time {fmt(point['step_time'])}",
                 f"{fmt(point['displacement'])} {unit} / {fmt(point['effort'])} {effort}")
                for point in curve
            ]
        yield table(rows)
        yield Spacer(1, 5)
        yield p("Opposite forces can cancel in the net reaction. Effort measures resistance along the prescribed motion.", "small")
    for fit in summary.get("interference_fits") or []:
        yield p("Virtual bore - seated fit", "heading")
        estimates = fit.get("derived_estimates") or {}
        area, nominal = fit.get("contact_area_mm2"), fit.get("nominal_bore_area_mm2")
        rows = [
            ("Bore diameter [mm]", fit.get("bore_diameter_mm")),
            ("Signed radial gap [mm]", fit.get("radial_gap_mm")),
            ("Reference pin diameter [mm]", fit.get("reference_pin_diameter_mm")),
            ("Engagement interval [mm]", fit.get("engagement_mm")),
            ("Mean radial compression [mm]", (fit.get("achieved_radial_compression_mm") or {}).get("mean")),
            ("Inner radius contraction [mm]", fit.get("inner_bore_contraction_mm")),
            ("Total normal force [N]", fit.get("total_normal_force_n")),
            ("Radial force [N]", fit.get("radial_compression_force_n")),
            ("Active area [mm2]", area),
            ("Active / nominal bore area [%]", 100 * area / nominal if nominal and area is not None else None),
            ("Full bore mean [MPa]", fit.get("nominal_bore_area_mean_pressure_mpa")),
            ("Active patch mean [MPa]", fit.get("mean_contact_pressure_mpa")),
            ("Peak pressure [MPa]", fit.get("max_contact_pressure_mpa")),
        ]
        yield table([(k, v) for k, v in rows if v is not None])
        if fit.get("inner_bore_contraction_mm") is not None and not fit.get("inner_bore_contraction_basis"):
            yield Spacer(1, 5)
            yield p("Legacy inner radius estimate gives extra weight to shared mesh points.", "small")

        estimates_rows = [
            ("Sliding / breakaway friction", f"{fmt(estimates.get('kinetic_mu'))} / {fmt(estimates.get('static_mu'))}"),
            ("Insertion sliding [N]", estimates.get("estimated_insertion_sliding_force_n")),
            ("Insertion breakaway [N]", estimates.get("estimated_insertion_breakaway_force_n")),
            ("Extraction sliding [N]", estimates.get("estimated_extraction_sliding_force_n")),
            ("Extraction breakaway [N]", estimates.get("estimated_extraction_breakaway_force_n")),
            ("Breakaway torque [N mm]", estimates.get("estimated_breakaway_torque_nmm")),
            ("Sliding torque [N mm]", estimates.get("estimated_sliding_torque_nmm")),
        ]
        yield KeepTogether([
            p("Seated resistance estimates", "heading"),
            p("The rigid bore seats without friction. The estimates use friction after seating. Peak push-in force and damage during entry are unknown."),
            table(estimates_rows),
        ])
        if estimates.get("self_ejecting"):
            yield p("The estimated outward push exceeds static friction. The pin may back out.")
        bands = fit.get("surface_contact_pressure_mpa") or []
        if bands:
            yield p("Contact along the pin", "heading")
            yield p("Each band averages pressure over the active patches only. Small patches and peak pressure depend on mesh size.", "small")
            yield table([("Distance from pin datum", "Patch mean / area / force")] + [
                (f"{fmt(b['z_start_mm'])} to {fmt(b['z_end_mm'])} mm",
                 f"{fmt(b['pressure_mpa'])} MPa / {fmt(b['area_mm2'])} mm2 / {fmt(b['force_n'])} N"
                 if b["area_mm2"] else "No active area") for b in bands
            ])


def render_report(folder):
    result = read_json(folder / "result.json")
    s, snapshot = result["summary"], result["config"]
    c = prepared_fields(snapshot)
    title = display_name(folder, snapshot["model_name"])
    strength = c["material"].get("strength_mpa")
    usage = 100 * s["max_von_mises_mpa"] / strength if strength else None
    buffer = BytesIO()
    document = SimpleDocTemplate(
        buffer,
        pagesize=A4,
        rightMargin=40,
        leftMargin=40,
        topMargin=49,
        bottomMargin=44,
        title=f"ProbablyConverges - {title}",
        author="ProbablyConverges",
    )
    print_settings = (s.get("print_configuration") or {}).get("settings")
    motion = bool(s.get("prescribed_displacements") or s.get("interference_fits"))
    surface = bool(c.get("all_load_faces") or c.get("load_faces")) or not motion
    load_description = (
        f"The largest predicted movement is {fmt(s['max_displacement_mm'])} mm."
        if not surface else
        f"Under the entered surface torque of {load_text(c)}, the largest predicted movement is {fmt(s['max_displacement_mm'])} mm. The applied axis and support reaction moment are recorded below."
        if c["load_kind"] == "torque"
        else f"Under the entered surface load of {load_text(c)}, the largest predicted movement is {fmt(s['max_displacement_mm'])} mm. The applied direction is shown by the arrows."
    )
    story = [
        p("STRUCTURAL STUDY / SAVED RESULT", "small"),
        p(title, "title"),
        p(f"{c['material']['name']} | Run {result['id'][:8]} | {snapshot['created'][:10]}", "small"),
        p(load_description),
    ]
    if motion:
        for item in s.get("prescribed_displacements") or []:
            story.append(p(f"{item['id']} applied effort {fmt(item.get('applied_effort'))} {item.get('unit', 'N')}"))
        for fit in s.get("interference_fits") or []:
            estimate = (fit.get("derived_estimates") or {}).get("estimated_insertion_sliding_force_n")
            if estimate is not None:
                story.append(p(f"Estimated insertion resistance while sliding at the selected engagement is {fmt(estimate)} N. Peak entry force is unknown."))
    if c.get("self_weight"):
        story.append(
            p(
                f"Self-weight of the part is also included: {fmt(hypot(*s.get('self_weight_force_n', [0, 0, 0])))} N, opposite study up. The multiplier applies only to the entered surface load.",
                "small",
            )
        )
    metrics = [
        [p("HOW FAR DOES IT MOVE?", "small"), p("MATERIAL REFERENCE USED", "small")],
        [
            p(f"{fmt(s['max_displacement_mm'])} mm", "metric"),
            p(
                f"{fmt(usage)}%"
                if usage is not None
                else "See indicators"
                if s.get("layer_indicators")
                else "No reference",
                "metric",
            ),
        ],
        [
            p(
                f"{fmt(s['max_displacement_mm'] / 25.4)} inches at the most displaced point",
                "small",
            ),
            p(
                f"Peak stress {fmt(s['max_von_mises_mpa'])} MPa / stress reference {fmt(strength)} MPa"
                if strength
                else "See the layer and yield indicator comparisons later in this report."
                if s.get("layer_indicators")
                else "No stress reference supplied; strength is not assessed.",
                "small",
            ),
        ],
    ]
    cards = Table(metrics, colWidths=[257.5, 257.5], hAlign="LEFT")
    cards.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#edf5f4")),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 12),
                ("RIGHTPADDING", (0, 0), (-1, -1), 12),
                ("TOPPADDING", (0, 0), (-1, 0), 10),
                ("BOTTOMPADDING", (0, -1), (-1, -1), 8),
            ]
        )
    )
    story += [cards, Spacer(1, 12)]
    if (folder / "view.png").exists():
        story.append(Image(str(folder / "view.png"), width=515, height=515 * 1050 / 1600))
        story.append(
            p(
                "The view and color scale above are captured from this saved study. Movement may be exaggerated to make bending visible; the labeled numerical values remain actual predictions.",
                "small",
            )
        )
    else:
        story.append(
            p(
                "No result image was captured for this report. Open the saved result and select View report to include the current view."
            )
        )
    if s.get("layer_indicators") and (
        s["layer_indicators"]["layer_demand"]["value"] >= 100
        or s["layer_indicators"]["yield_demand"]["value"] >= 100
    ):
        conclusion = "At least one layer or yield indicator meets or exceeds its selected reference. The elastic model does not simulate layer separation or permanent deformation."
    elif usage is not None and usage > 100:
        conclusion = (
            "The selected stress reference is exceeded. With the saved hardening curve, the peak permanent (plastic) strain is about "
            + fmt(s["max_equivalent_plastic_strain_percent"])
            + "%. This estimates what stays bent, not the eventual failure load."
            if s.get("max_equivalent_plastic_strain_percent") is not None
            else "The selected stress reference is exceeded. This simple model cannot predict permanent deformation or the eventual failure load."
        )
    elif any("large enough" in n for n in s["notes"]):
        conclusion = "The calculated distortion may be too large for this small-deformation model. Treat the movement and stress estimates with that limitation."
    elif motion:
        conclusion = "The response depends on the selected constraints and material model. This run cannot establish a breaking load."
    else:
        conclusion = "This is an estimate for solid material with perfectly held supports. It helps compare designs; it is not a measured breaking load for a printed part."
    story += [
        p(conclusion),
        PageBreak(),
        p("What this result means", "title"),
        p("Movement", "heading"),
        p(
            "How far each point moves from its original position. The maximum can occur away from the loaded surface. The on-screen exaggeration changes the drawing, not the reported movement."
        ),
        p("Material stress", "heading"),
        p(
            f"The highest calculated internal stress is {fmt(s['max_von_mises_mpa'])} MPa. Stress describes force per area: 1 MPa = 1 N/mm2. The von Mises measure combines different stress components for comparison with a stress reference. Plot colors are smoothed; the reported peak uses raw calculation samples."
        ),
        p("Material reference used", "heading"),
        p(
            "The percentage compares peak stress with the selected stress reference. A datasheet strength or user-assumed threshold is not a measured yield or fatigue limit. The selected source and assumptions are recorded below; reference values do not change this elastic calculation."
        ),
        *arrangement_evidence(s),
        p("How this study was set up", "heading"),
        table(
            [
                ("Material", c["material"]["name"]),
                *([
                    ("Perimeter walls", print_settings.get("wall_count")),
                    ("Infill", f"{fmt(print_settings.get('infill_percent'))}% {print_settings.get('pattern', '')}"),
                ] if print_settings else []),
                ("Stress reference kind", c["material"].get("strength_type") or "None"),
                *([
                    (
                        "Entered load",
                        f"{load_text(c, multiplied=False)} x {fmt(c['multiplier'])} multiplier",
                    ),
                    ("Surface load after multiplier", load_text(c)),
                    (
                        "Torque axis [X, Y, Z]" if c["load_kind"] == "torque" else "Direction [X, Y, Z]",
                        c["direction"],
                    ),
                ] if surface else []),
                *(
                    [
                        ("Offset assembly arm lengths [mm]", c["offset_load"]["lengths_mm"]),
                        ("Offset assembly joint angles [degrees]", c["offset_load"]["angles_deg"]),
                        ("Offset assembly rotation [degrees]", c["offset_load"]["rotation_deg"]),
                        ("Offset force moment at bore [N mm]", s.get("offset_moment_nmm")),
                    ]
                    if c.get("offset_load")
                    else []
                ),
                *(
                    [
                        ("Shaft shoulder faces", c["offset_load"]["bearing"]["seat_faces"]),
                        ("Selected bore quarters", [q + 1 for q in c["offset_load"]["bearing"]["bore_quarters"]]),
                        ("Bearing-plane rotation [degrees]", c["offset_load"]["bearing"]["bore_rotation_deg"]),
                        ("Shoulder half-width / half-height [mm]", [c["offset_load"]["bearing"]["seat_half_width_mm"], c["offset_load"]["bearing"]["seat_half_height_mm"]]),
                    ]
                    if (c.get("offset_load") or {}).get("bearing")
                    else []
                ),
                *(
                    [
                        ("Tail-bearing face", c["offset_load"]["bearing"]["tail"]["face"]),
                        ("Shaft insertion length [mm]", c["offset_load"]["bearing"]["tail"]["length_mm"]),
                        ("Tail contact search distance [mm]", c["offset_load"]["bearing"]["tail"]["capture_mm"]),
                    ]
                    if ((c.get("offset_load") or {}).get("bearing") or {}).get("tail")
                    else []
                ),
                ("Study up [X, Y, Z]", study_up_or_legacy(c)),
                (
                    "Part self-weight",
                    "Included at ordinary gravity" if c.get("self_weight") else "Omitted",
                ),
                (
                    "Deformation model",
                    ("Large deflection" if c.get("large_deflection") else "Small deformation")
                    + (" with plasticity" if c.get("plasticity") else ", elastic"),
                ),
                ("Fixed surfaces (CAD IDs)", c["fixed_faces"]),
                ("Pinned hole surfaces (CAD IDs)", c.get("pinned_hole_faces") or "Not used"),
                ("Sliding plane surfaces (CAD IDs)", c.get("sliding_plane_faces") or "Not used"),
                *([("Loaded surfaces (CAD IDs)", c.get("all_load_faces", c.get("load_faces")))] if surface else []),
            ]
        ),
        *(
            [
                p("Layer and yield indicators", "heading"),
                table(
                    [
                        (
                            "Peak layer opening / shear [MPa]",
                            f"{fmt(s['layer_indicators']['layer_opening']['value'])} / {fmt(s['layer_indicators']['layer_shear']['value'])}",
                        ),
                        (
                            "Peak layer demand / yield-onset indicator",
                            f"{fmt(s['layer_indicators']['layer_demand']['value'])}% / {fmt(s['layer_indicators']['yield_demand']['value'])}%",
                        ),
                        (
                            "Indicator basis",
                            "Layer demand is the larger of opening and shear ratios at each point. Yield compares von Mises stress against an assumed onset. Peaks may occur at different locations.",
                        ),
                    ]
                ),
                Spacer(1, 5),
                p(
                    "These indicators estimate onset. They do not model combined opening-shear interaction, layer separation or permanent deformation.",
                    "small",
                ),
            ]
            if s.get("layer_indicators")
            else []
        ),
        KeepTogether([p("Assumptions", "heading"),
        p(
            (
                "Layer-aware model with walls, skins and homogenized infill. Individual toolpaths are not modeled. "
                if print_settings else "Solid layer-aware directional elastic approximation; print lines and infill are not modeled. "
                if c.get("layer_orientation")
                else "One solid isotropic elastic material; print layers and infill are not modeled. "
            )
            + (
                "Yielding is included through the material's saved isotropic hardening curve; reported permanent strain is an estimate, not a measured set. "
                if c.get("plasticity")
                else "Plasticity is not included. "
            )
            + ("The saved motion and contact assumptions are described above. Creep and impact are excluded. "
               "Only one mesh was assessed." if motion else "Fixed/keying patches are completely held still. Any coupled bolt-hole region is held by a pinned rigid-body coupling at its centroid (fixed translation, free rotation). Surface load is distributed across selected faces. Contact, creep and impact are not included. Only one mesh was assessed. Solver-specific assumptions are recorded in the technical notes.")
        )]),
        PageBreak(),
        p("Technical record", "title"),
        p(
            "These details preserve the calculation behind the plain-language summary. Numerical checks assess the equation solution, not real-world strength.",
            "small",
        ),
    ]
    if (folder / "setup.png").exists():
        story[-3:-3] = [
            PageBreak(),
            p("Supports and loading", "title"),
            Image(str(folder / "setup.png"), width=515, height=515 * 1050 / 1600),
            p(
                "When enabled, diamonds mark fixed supports, spheres mark pinned holes, squares mark sliding planes, and arrows show load directions. This image uses the saved run's physical selections and the same indicator styling as the result image."
            ),
        ]
    rows = [
        ("Run / created (UTC)", f"{result['id']} / {snapshot['created']}"),
        ("Solver", s["solver"]),
        ("Software versions", s["versions"]),
        ("Geometry SHA256", snapshot["model_sha256"]),
        (
            "Stiffness / Poisson ratio",
            f"{fmt(c['material']['young_mpa'])} MPa / {fmt(c['material']['poisson'])}",
        ),
        ("Density", f"{fmt(c['material']['density_kg_m3'])} kg/m3"),
        ("Movement peak location [mm]", s["max_displacement_at_mm"]),
        ("Stress peak location [mm]", s["max_stress_at_mm"]),
        ("Stress marker basis", s.get("stress_location_basis", "integration-point location")),
        ("Maximum strain tensor norm", s["max_strain_norm"]),
        *(
            [
                (
                    "Peak permanent (plastic) strain",
                    f"{fmt(s['max_equivalent_plastic_strain_percent'])} %",
                ),
                (
                    "Hardening curve",
                    "; ".join(
                        f"{fmt(y)} MPa @ {e:g} plastic strain"
                        for y, e in (c["material"].get("plasticity_model") or {}).get("points", [])
                    )
                    or "See material record",
                ),
            ]
            if s.get("max_equivalent_plastic_strain_percent") is not None
            else []
        ),
        (
            "Stress reference / peak stress",
            s["reference_margin"] if s["reference_margin"] is not None else "Not assessed",
        ),
        (
            "Local refinement",
            (
                f"{fmt(c['mesh_refinement']['size_mm'])} mm near faces {c['mesh_refinement']['faces']}; blend distance {fmt(c['mesh_refinement']['distance_mm'])} mm"
                if c.get("mesh_refinement")
                else "None"
            ),
        ),
        (
            "Mesh size / elements / DOFs",
            f"{fmt(c['mesh_mm'])} mm / {s['elements']:,} / {s['dofs']:,}",
        ),
        ("Minimum mesh quality (SICN)", s["min_mesh_quality"]),
        ("Loaded surface area [mm2]", s["loaded_area_mm2"]),
        ("Applied force [X, Y, Z; N]", s["applied_force_n"]),
        ("Net reaction [X, Y, Z; N]" if motion else "Support reaction [X, Y, Z; N]", s["reaction_force_n"]),
        *(
            [
                ("Applied moment [X, Y, Z; N mm]", s["applied_moment_nmm"]),
                ("Support reaction moment [X, Y, Z; N mm]", s["reaction_moment_nmm"]),
            ]
            if s.get("applied_moment_nmm") is not None
            else []
        ),
        *(
            [
                (f"Load {index + 1} applied torque [X, Y, Z; N mm]", load["moment_nmm"])
                for index, load in enumerate(s.get("loads") or [])
                if load.get("moment_nmm") is not None
            ]
        ),
        ("Relative force imbalance", s["force_balance_relative"]),
        ("Relative free-DOF residual", s["free_residual_relative"]),
        ("Moment balance error [N mm]", s["moment_balance_error_nmm"]),
    ]
    if c.get("layer_orientation"):
        layer = c["layer_orientation"]
        rows.insert(
            4,
            (
                "Print-bed face / build direction in study coordinates",
                f"{layer['face']} / {layer['build_direction']}",
            ),
        )
        rows.insert(5, ("Directional material properties", str(layer.get("properties", {}))))
        rows = [row for row in rows if row[0] != "Stiffness / Poisson ratio"]
    story += [
        table(rows),
        p("Material data and calculation notes", "heading"),
        p(c["material"]["notes"], "small"),
    ]
    for parameter, choice in c["material"].get("parameter_choices", {}).items():
        source_property = choice.get("source_property", {})
        description = f"{parameter}: {choice.get('value')} {choice.get('unit')}; use: {choice.get('purpose')}. "
        if source_property:
            description += f"Source: {choice.get('source_material_name')}, {source_property.get('label')} ({source_property.get('orientation')}), {source_property.get('value')} {source_property.get('unit')} x {choice.get('factor')}; page {source_property.get('source_page')}. "
        description += choice.get("assumptions", "")
        story.append(p(description, "small"))
    source = c["material"].get("source")
    source_title = (
        c["material"].get("reference_data", {}).get("document", {}).get("title") or source
    )
    if source:
        story.append(
            Paragraph(
                f'Material reference: <link href="{escape(source, {chr(34): "&quot;"})}" color="#1b7169">{text(source_title)}</link>',
                STYLES["small"],
            )
        )
    for note in s["notes"]:
        if note != c["material"]["notes"]:
            story.append(p(note, "small"))

    def footer(canvas, doc):
        canvas.saveState()
        canvas.setFont("Report", 8)
        canvas.setFillColor(MUTED)
        canvas.drawString(40, 24, f"ProbablyConverges | {result['id'][:8]} | Solid-part estimate")
        canvas.drawRightString(A4[0] - 40, 24, f"{doc.page}")
        canvas.restoreState()

    document.build(story, onFirstPage=footer, onLaterPages=footer)
    return buffer.getvalue()
