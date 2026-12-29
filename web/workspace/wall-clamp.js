import { el, icon } from './dom.js';
import { formatNumber, formatSmallLengthMm } from '../number-format.js';
import { APPEARANCE_DEFAULTS } from '../viewer/appearance-settings.js';

export const clampRoles = [
  { id: 'backing_faces', role: 'clamp_wall', label: 'Backing surface', step: 1, types: ['Plane'] },
  { id: 'bore_faces', role: 'clamp_bore', label: 'Screw hole', step: 2, types: ['Cylinder'] },
  { id: 'seat_faces', role: 'clamp_seat', label: 'Head seat', step: 3, types: ['Plane', 'Cone'] },
].map((entry) => ({ ...entry, color: APPEARANCE_DEFAULTS[`${entry.role}_color`] }));

const FRICTION_TRIALS = [0.2, 0.4, 0.6];
export const trialFrictionBasis = (value) => `Assumed surface friction trial (μ = ${value})`;

export function newMountScrew(family = 'metric') {
  return {
    family: family === 'inch' ? 'inch' : 'metric',
    bore_faces: [],
    seat_faces: [],
    force_n: null,
    nominal_size: null,
    shank_mm: null,
    head_mm: null,
    angle_deg: null,
    seating_offset_mm: null,
  };
}

export function newScrewMount(family = 'metric') {
  return {
    backing_faces: [],
    friction: 0.4,
    friction_basis: trialFrictionBasis(0.4),
    screws: [newMountScrew(family)],
  };
}

export function clampScrews(mount) {
  return Array.isArray(mount?.screws) ? mount.screws : [];
}

export function activeClampScrew(mount, index = 0) {
  if (!mount) return null;
  const screws = clampScrews(mount);
  if (!screws.length) return null;
  const screw = screws[index] ?? screws[0];
  return {
    ...screw,
    backing_faces: mount.backing_faces ?? [],
    friction: mount.friction ?? null,
    friction_basis: mount.friction_basis ?? 'Assumed',
  };
}

export function updateClampScrew(mount, index, edited) {
  if (!edited) return null;
  const { backing_faces, friction, friction_basis, ...screw } = edited;
  const screws = clampScrews(mount).map((entry) => ({ ...entry }));
  const safeIndex = Math.max(0, Math.min(index, Math.max(0, screws.length - 1)));
  screws[safeIndex] = {
    family: screw.family === 'inch' ? 'inch' : 'metric',
    bore_faces: [...(screw.bore_faces ?? [])],
    seat_faces: [...(screw.seat_faces ?? [])],
    force_n: screw.force_n ?? null,
    nominal_size: screw.nominal_size ?? null,
    shank_mm: screw.shank_mm ?? null,
    head_mm: screw.head_mm ?? null,
    angle_deg: screw.angle_deg ?? null,
    seating_offset_mm: screw.seating_offset_mm ?? null,
  };
  return {
    backing_faces: [...(backing_faces ?? mount?.backing_faces ?? [])],
    friction: friction !== undefined ? friction : (mount?.friction ?? null),
    friction_basis: friction_basis !== undefined ? friction_basis : (mount?.friction_basis ?? 'Assumed'),
    screws,
  };
}

export function clampRoleFaces(mount, role) {
  if (!mount) return [];
  if (role === 'backing_faces') return mount.backing_faces ?? [];
  return clampScrews(mount).flatMap((screw) => screw[role] ?? []);
}

export function clampFaces(mount) {
  if (!mount) return [];
  return clampRoles.flatMap(({ id }) => clampRoleFaces(mount, id));
}

export function clampBodyInfo(mount, model) {
  if (!mount || !model?.assembly) return null;
  const faceMap = new Map((model.faces ?? []).map((face) => [face.id, face]));
  const bodyNames = new Map((model.assembly.instances ?? []).map((inst) => [inst.id, inst.name || `Body ${inst.id}`]));
  const backingFaces = mount.backing_faces ?? [];
  const backingBodies = [...new Set(backingFaces.map((id) => faceMap.get(id)?.instance_id).filter((id) => id != null))];
  const allFaces = clampFaces(mount);
  const allBodies = [...new Set(allFaces.map((id) => faceMap.get(id)?.instance_id).filter((id) => id != null))];
  const instanceId = backingBodies[0] ?? allBodies[0] ?? null;
  const name = instanceId != null ? (bodyNames.get(instanceId) ?? `Body ${instanceId}`) : null;
  const backingMismatch = backingBodies.length > 1;
  let screwMismatch = null;
  if (instanceId != null) {
    for (const [index, screw] of clampScrews(mount).entries()) {
      for (const [role, label] of [['bore_faces', 'screw hole'], ['seat_faces', 'head seat']]) {
        const bad = (screw[role] ?? []).find((id) => {
          const owner = faceMap.get(id)?.instance_id;
          return owner != null && owner !== instanceId;
        });
        if (bad != null) {
          screwMismatch = { screwIndex: index + 1, role: label, faceId: bad };
          break;
        }
      }
      if (screwMismatch) break;
    }
  }
  const backingAreaMm2 = backingFaces.reduce((sum, id) => sum + (faceMap.get(id)?.area_mm2 ?? 0), 0);
  return { instanceId, name, backingMismatch, screwMismatch, backingAreaMm2 };
}

export function clampIssue(mount, model = null, connections = null) {
  if (!mount) return '';
  if (!mount.backing_faces?.length) return 'Select the flat backing surface for the screw mount.';
  if (model?.assembly) {
    const body = clampBodyInfo(mount, model);
    if (body?.backingMismatch)
      return 'The backing surface spans more than one assembly body. Pick backing faces that all sit on the same body.';
    if (body?.screwMismatch) {
      return `Screw ${body.screwMismatch.screwIndex}'s ${body.screwMismatch.role} faces must sit on the same body as the backing surface (${body.name}).`;
    }
  }
  if (Array.isArray(connections) && connections.length) {
    const hasUnfastenedContact = connections.some((pair) => {
      if (pair?.behavior !== 'contact') return false;
      const hasThreaded = Array.isArray(pair.fasteners) && pair.fasteners.some(
        (f) => (f?.receiver_role ?? 'threaded_hole') === 'threaded_hole',
      );
      return !hasThreaded || (pair.parameters?.fit?.gap_mm ?? 0) < 0;
    });
    if (hasUnfastenedContact) {
      return [
        'A screw mount can\u2019t be combined with unfastened sliding contact or an interference fit in Guided Setup yet.',
        'Every touching pair must either be bonded together or held by threaded fasteners (with clearance, not interference).',
        'Remove or change the unsupported touching pairs, or drop the screw mount.',
      ].join(' ');
    }
    const connFaces = new Set();
    for (const pair of connections) {
      if (pair?.primaryFaceRef?.face_id != null) connFaces.add(pair.primaryFaceRef.face_id);
      if (pair?.secondaryFaceRef?.face_id != null) connFaces.add(pair.secondaryFaceRef.face_id);
      for (const fastener of pair?.fasteners ?? []) {
        for (const key of ['receiver_bore_faces', 'clearance_bore_faces', 'head_seat_faces']) {
          for (const fid of fastener?.[key] ?? []) connFaces.add(fid);
        }
      }
    }
    if (clampFaces(mount).some((id) => connFaces.has(id))) {
      return 'A face can\u2019t serve the screw mount and an assembly connection or fastener at the same time. Clear the connection or fastener side, or pick different screw mount faces.';
    }
  }
  const screws = clampScrews(mount);
  if (!screws.length) return 'Add at least one screw to the screw mount.';
  for (const [index, screw] of screws.entries()) {
    if (!screw.bore_faces?.length || !screw.seat_faces?.length) {
      return `Select the screw hole and head seat for Screw ${index + 1}.`;
    }
    if (!(screw.force_n > 0)) return `Enter the clamp force for Screw ${index + 1}.`;
  }
  if (mount.friction == null || !(mount.friction >= 0)) return 'Enter surface friction (0 or greater).';
  const faces = clampFaces(mount);
  return new Set(faces).size === faces.length ? '' : 'Two screws share a hole or head seat face: each screw needs its own hole and head seat.';
}

export function clampFootprintSvg(footprint, screws2d = [], activeIndex = 0, candidates2d = [], frame = null) {
  const rawLoops = footprint?.loops_2d;
  if (!Array.isArray(rawLoops) || !rawLoops.length) return null;

  // Rotate the 2D backing plane so study-up (+Z by default) points straight up
  // in the SVG, regardless of which screw hole anchored the backend frame.
  let rotate = (u, v) => [u, v];
  if (Array.isArray(frame?.x) && Array.isArray(frame?.y)) {
    const up = Array.isArray(frame.up) && frame.up.length === 3 ? frame.up : [0, 0, 1];
    const upU = up[0] * frame.x[0] + up[1] * frame.x[1] + up[2] * frame.x[2];
    const upV = up[0] * frame.y[0] + up[1] * frame.y[1] + up[2] * frame.y[2];
    const len = Math.hypot(upU, upV);
    if (len > 0.1) {
      const evU = upU / len;
      const evV = upV / len;
      // Right-handed rotation (det = +1) so the footprint is never mirrored.
      const euU = evV;
      const euV = -evU;
      rotate = (u, v) => [u * euU + v * euV, u * evU + v * evV];
    }
  }

  const loops = rawLoops.map((loop) => loop.map(([u, v]) => rotate(u, v)));
  screws2d = screws2d.map((s) => {
    const [u, v] = rotate(s.u, s.v);
    return { ...s, u, v };
  });
  candidates2d = candidates2d.map((c) => {
    const [u, v] = rotate(c.u, c.v);
    return { ...c, u, v };
  });

  let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
  for (const loop of loops) {
    for (const [u, v] of loop) {
      if (u < uMin) uMin = u;
      if (u > uMax) uMax = u;
      if (v < vMin) vMin = v;
      if (v > vMax) vMax = v;
    }
  }
  if (!Number.isFinite(uMin) || !Number.isFinite(vMin)) return null;
  const w = Math.max(uMax - uMin, 1);
  const h = Math.max(vMax - vMin, 1);
  const pad = Math.max(w, h) * 0.08;
  const vbW = 320;
  const vbH = Math.max(108, Math.min(180, Math.round((vbW * (h + 2 * pad)) / (w + 2 * pad))));
  const scale = Math.min((vbW - 20) / (w + 2 * pad), (vbH - 20) / (h + 2 * pad));
  const cx = (uMin + uMax) / 2;
  const cy = (vMin + vMax) / 2;
  const mapX = (u) => vbW / 2 + (u - cx) * scale;
  const mapY = (v) => vbH / 2 - (v - cy) * scale;

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${vbW} ${vbH}`);
  svg.setAttribute('width', '100%');
  svg.setAttribute('role', 'img');
  const openings = footprint.opening_count ?? 0;
  const candSuffix = candidates2d.length
    ? ` and ${candidates2d.length} matching unassigned hole${candidates2d.length === 1 ? '' : 's'}`
    : '';
  svg.setAttribute(
    'aria-label',
    `Backing footprint (${formatNumber(footprint.area_mm2, 1)} mm²${openings ? `, ${openings} opening${openings === 1 ? '' : 's'}` : ''}) with ${screws2d.length || 1} screw position${screws2d.length === 1 ? '' : 's'}${candSuffix}`,
  );

  const d = loops
    .filter((loop) => loop.length >= 3)
    .map((loop) => `M${loop.map(([u, v]) => `${mapX(u).toFixed(1)},${mapY(v).toFixed(1)}`).join('L')}Z`)
    .join(' ');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', d);
  path.setAttribute('fill', 'rgba(34, 211, 238, 0.20)');
  path.setAttribute('fill-rule', 'evenodd');
  path.setAttribute('stroke', '#22d3ee');
  path.setAttribute('stroke-width', '1.4');
  svg.append(path);

  for (const cand of candidates2d) {
    if (!Number.isFinite(cand.u) || !Number.isFinite(cand.v)) continue;
    const sx = mapX(cand.u);
    const sy = mapY(cand.v);
    const r = Math.max(4.5, Math.min(9, ((cand.diameterMm ?? 4) / 2) * scale));
    const ring = document.createElementNS(svg.namespaceURI, 'circle');
    ring.setAttribute('cx', sx.toFixed(1));
    ring.setAttribute('cy', sy.toFixed(1));
    ring.setAttribute('r', r.toFixed(1));
    ring.setAttribute('fill', 'rgba(34, 211, 238, 0.16)');
    ring.setAttribute('stroke', '#38bdf8');
    ring.setAttribute('stroke-width', '1.5');
    ring.setAttribute('stroke-dasharray', '2.5 2');
    svg.append(ring);
  }

  for (const screw of screws2d) {
    if (!Number.isFinite(screw.u) || !Number.isFinite(screw.v)) continue;
    const isActive = screw.index === activeIndex;
    const sx = mapX(screw.u);
    const sy = mapY(screw.v);
    const r = Math.max(isActive ? 5.5 : 4.2, Math.min(9, ((screw.diameterMm ?? 4) / 2) * scale));
    const circle = document.createElementNS(svg.namespaceURI, 'circle');
    circle.setAttribute('cx', sx.toFixed(1));
    circle.setAttribute('cy', sy.toFixed(1));
    circle.setAttribute('r', r.toFixed(1));
    circle.setAttribute('fill', isActive ? '#f59e0b' : screw.complete ? '#a78bfa' : 'none');
    circle.setAttribute('stroke', isActive ? '#fef3c7' : '#a78bfa');
    circle.setAttribute('stroke-width', isActive ? '1.8' : '1.4');
    svg.append(circle);
    const label = document.createElementNS(svg.namespaceURI, 'text');
    label.setAttribute('x', sx.toFixed(1));
    label.setAttribute('y', (sy - r - 3).toFixed(1));
    label.setAttribute('text-anchor', 'middle');
    label.setAttribute('font-size', isActive ? '10' : '9');
    label.setAttribute('font-weight', isActive ? '700' : '500');
    label.setAttribute('fill', isActive ? '#fde68a' : '#cbd5e1');
    label.textContent = String(screw.index + 1);
    svg.append(label);
  }
  return svg;
}

export function clampSection(hardware) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 320 142');
  svg.setAttribute('width', '100%');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Screw and seat section through the screw axis, with the backing plane below');
  const [inner, outer] = hardware.seat_diameters_mm.map((d) => d / 2);
  const shank = hardware.shank_diameter_mm / 2;
  const head = hardware.head_diameter_mm / 2;
  const bottom = hardware.bore_axial_mm[1];
  const slope = hardware.head_slope;
  const rim = hardware.seat_rim_mm;
  const top = hardware.head_top_mm;
  const scale = Math.min(114 / Math.max(outer, head), 94 / Math.max(top, rim, bottom, 1));
  const coordinates = (pairs) => pairs.map(([r, z]) => [160 + r * scale, 116 - z * scale].join(',')).join(' ');
  const draw = (pairs, stroke, fill = 'none') => {
    const shape = document.createElementNS(svg.namespaceURI, fill === 'none' ? 'polyline' : 'polygon');
    shape.setAttribute('points', coordinates(pairs));
    shape.setAttribute('stroke', stroke);
    shape.setAttribute('stroke-width', '2');
    shape.setAttribute('fill', fill);
    svg.append(shape);
  };
  const d = hardware.bore_diameter_mm / 2;
  draw([[-140 / scale, 0], [140 / scale, 0]], '#22d3ee');
  for (const sign of [-1, 1]) {
    const points = hardware.seat_angle_deg
      ? [[d, 0], [d, bottom], [inner, bottom], [outer, rim]]
      : [[d, 0], [d, bottom], [outer, rim]];
    draw(points.map(([r, z]) => [r * sign, z]), '#f9bd65');
  }
  const neck = top - slope * (head - shank);
  const crown = top + (slope ? 0 : Math.min(0.25 * head, 1));
  draw([[-shank, -0.12 * bottom], [-shank, neck], [-head, top], [-head, crown],
    [head, crown], [head, top], [shank, neck], [shank, -0.12 * bottom]], '#a78bfa', '#454264');
  return svg;
}

export function clampSeatHint({ head_angle_deg: head, seat_angle_deg: seat, notices }) {
  // Match the angle notice in pc/hardware.py before rounding for display.
  if (!(head > 0 && seat > 0 && Math.abs(head - seat) > 0.25)) return null;
  const edge = head > seat ? 'outer' : 'inner';
  const more = notices?.length ? ' (See Seat fit details below.)' : '';
  return `${formatNumber(seat)}° seat · Angle mismatch can concentrate stress at the ${edge} edge.${more}`;
}

export function clampHardwareText(hardware) {
  const familyLabel = hardware?.family === 'inch' ? 'Inch' : 'Metric';
  const head = hardware.head_angle_deg == null
    ? 'Flat bearing head'
    : `${formatNumber(hardware.head_angle_deg)}° countersunk head`;
  const adjusted = hardware.custom_dimensions && hardware.nominal !== 'Custom' ? ' (adjusted)' : '';
  return `${familyLabel} · ${hardware.nominal}${adjusted} · ${head}`;
}

export function screwHardwareSummary(screw, hardware = null) {
  if (hardware) return clampHardwareText(hardware);
  const familyLabel = screw?.family === 'inch' ? 'Inch' : 'Metric';
  const sizeLabel = screw?.nominal_size || 'Auto size';
  const hasCustom = Boolean(
    screw?.shank_mm != null ||
    screw?.head_mm != null ||
    screw?.angle_deg != null ||
    screw?.seating_offset_mm != null,
  );
  return `${familyLabel} · ${sizeLabel}${hasCustom ? ' (custom)' : ''}`;
}

const clampPickGuides = {
  backing_faces: 'Click the flat face pressing against the wall, plate, or mounting surface.',
  bore_faces: 'Click the cylindrical hole around the screw. (Shift+click for one half.)',
  seat_faces: 'Click the flat or conical face under the screw head. (Shift+click for one half.)',
};

export function clampEditor(activeScrew, activePick, callbacks, previewRoot) {
  if (!activeScrew) return el('div', { class: 'clamp-editor-body' });

  const familyBtn = (id, text, label) => el('button', {
    class: 'conn-seg-btn',
    type: 'button',
    text,
    'aria-label': label,
    title: label,
    'aria-pressed': String(activeScrew.family === id),
    onclick: () => callbacks.change({
      ...activeScrew,
      family: id,
      nominal_size: activeScrew.family === id ? activeScrew.nominal_size : null,
    }),
  });

  const numericInput = (key, min, placeholder = '', id = null) => el('input', {
    ...(id ? { id } : {}),
    type: 'number',
    class: 'form-control setup-matrix-input',
    step: 'any',
    min,
    value: activeScrew[key] ?? '',
    placeholder,
    onchange: (event) => {
      if (!event.target.reportValidity()) return;
      const value = Number.isFinite(event.target.valueAsNumber) ? event.target.valueAsNumber : null;
      const next = { ...activeScrew, [key]: value };
      if (
        key === 'friction' &&
        value !== activeScrew.friction &&
        activeScrew.friction_basis === trialFrictionBasis(activeScrew.friction)
      ) {
        next.friction_basis = 'User entered';
      }
      callbacks.change(next);
    },
  });

  const numeric = (label, key, min, placeholder = '') =>
    el('label', { class: 'field-label' }, [label, numericInput(key, min, placeholder)]);

  const bucketWrap = el('div', { class: 'conn-fastener-buckets' }, clampRoles.map(({ id, label, step, color }) => {
    const count = activeScrew[id]?.length ?? 0;
    const active = activePick === id;
    const dot = el('span', { class: 'conn-fastener-dot' });
    dot.style.background = color;
    const countText = `${count} ${count === 1 ? 'face' : 'faces'}`;
    const card = el('div', {
      class: `conn-fastener-bucket conn-fastener-bucket-compact${active ? ' active' : ''}${count ? ' has-selection' : ''}`,
      role: 'button',
      tabindex: '0',
      title: `Click to pick ${label.toLowerCase()}`,
    }, [
      el('div', { class: 'conn-fastener-bucket-head' }, [
        el('span', { class: 'conn-fastener-bucket-pick' }, [dot, `${step}. ${label}`]),
        el('div', { class: 'conn-fastener-bucket-right' }, [
          el('span', { class: 'conn-fastener-count-pill', text: countText }),
          count
            ? el('button', {
                type: 'button',
                class: 'text-button',
                text: 'Clear',
                'aria-label': `Clear ${label.toLowerCase()}`,
                onclick: (event) => {
                  event.stopPropagation();
                  callbacks.change({ ...activeScrew, [id]: [] });
                },
              })
            : null,
        ]),
      ]),
      active ? el('p', { class: 'hint conn-fastener-pick-guide', text: clampPickGuides[id] }) : null,
    ]);
    const activate = () => callbacks.pick(id);
    card.addEventListener('click', activate);
    card.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        activate();
      }
    });
    return card;
  }));

  const hwTable = el('table', { class: 'setup-prop-matrix conn-fastener-matrix' }, [
    el('tbody', {}, [
      el('tr', {}, [
        el('th', { scope: 'row', class: 'setup-matrix-label', text: 'Hardware' }),
        el('td', { class: 'setup-matrix-val' }, [
          el('div', { class: 'conn-behavior-seg conn-fastener-type-seg', role: 'group', 'aria-label': 'Hardware family' }, [
            familyBtn('metric', 'Metric', 'Metric hardware'),
            familyBtn('inch', '🦅 Inch', 'Inch hardware'),
          ]),
        ]),
      ]),
      el('tr', {}, [
        el('th', { scope: 'row', class: 'setup-matrix-label', text: 'Clamp force' }),
        el('td', { class: 'setup-matrix-val' }, [
          el('div', { class: 'conn-fastener-hw-inline' }, [
            numericInput('force_n', 0.000001, 'e.g. 50'),
            el('span', { class: 'hint', text: 'N' }),
          ]),
        ]),
      ]),
      el('tr', {}, [
        el('th', { scope: 'row', class: 'setup-matrix-label' }, [
          el('div', { class: 'summary-label-wrap' }, [
            el('label', { for: 'screwMountFriction', text: 'Friction (μ)' }),
            el('button', {
              type: 'button',
              class: 'help-q',
              'data-glossary': 'surface-friction',
              title: 'Choose a surface friction coefficient',
              'aria-label': 'Choose a surface friction coefficient',
            }, [icon('circle-question-mark', { size: 12 })]),
          ]),
        ]),
        el('td', { class: 'setup-matrix-val' }, [
          el('div', { class: 'conn-fastener-hw-inline' }, [
            numericInput('friction', 0, '', 'screwMountFriction'),
          ]),
        ]),
      ]),
      el('tr', {}, [
        el('th', { scope: 'row', class: 'setup-matrix-label', text: 'Trials' }),
        el('td', { class: 'setup-matrix-val' }, [
          el('div', { class: 'conn-behavior-seg conn-fastener-type-seg', role: 'group', 'aria-label': 'Trial friction values' }, FRICTION_TRIALS.map((value) =>
            el('button', {
              type: 'button',
              class: `conn-seg-btn${activeScrew.friction === value && activeScrew.friction_basis === trialFrictionBasis(value) ? ' active' : ''}`,
              text: value === 0.4 ? '0.4 · trial' : String(value),
              'aria-pressed': String(activeScrew.friction === value && activeScrew.friction_basis === trialFrictionBasis(value)),
              onclick: () => callbacks.change({
                ...activeScrew,
                friction: value,
                friction_basis: trialFrictionBasis(value),
              }),
            }),
          )),
        ]),
      ]),
    ]),
  ]);

  const section = el('div', { class: 'clamp-editor-body' }, [
    bucketWrap,
    hwTable,
    previewRoot,
    el('details', {
      class: 'conn-manual-ids',
      open: callbacks.detailsOpen ? '' : null,
      ontoggle: (event) => callbacks.details(event.target.open),
    }, [
      el('summary', { text: 'Hardware & model details' }),
      ...(callbacks.hardware?.nominal_choices?.length ? [
        el('label', { class: 'field-label' }, ['Nominal screw size', el('select', {
          class: 'form-control',
          onchange: (event) => callbacks.change({ ...activeScrew, nominal_size: event.target.value || null }),
        }, [
          el('option', { value: '', text: 'Automatic', selected: activeScrew.nominal_size ? null : '' }),
          ...callbacks.hardware.nominal_choices.map((size) => el('option', {
            value: size,
            text: size,
            selected: size === activeScrew.nominal_size ? '' : null,
          })),
        ])]),
      ] : []),
      ...(callbacks.hardware ? [el('p', {
        class: 'hint',
        text: `Diametral clearance ${formatSmallLengthMm(callbacks.hardware.clearance_mm)}`,
      })] : []),
      el('div', { class: 'two-col' }, [
        numeric('Shank diameter (mm)', 'shank_mm', 0.000001, 'Automatic'),
        numeric('Head diameter (mm)', 'head_mm', 0.000001, 'Automatic'),
      ]),
      el('div', { class: 'two-col' }, [
        numeric('Countersunk head angle (°)', 'angle_deg', 30.001, 'Automatic'),
        numeric('Initial head gap (mm)', 'seating_offset_mm', 0, 'Automatic'),
      ]),
      el('label', { class: 'field-label' }, ['Friction basis', el('input', {
        class: 'form-control',
        value: activeScrew.friction_basis ?? 'Assumed',
        maxlength: '500',
        onchange: (event) => callbacks.change({ ...activeScrew, friction_basis: event.target.value }),
      })]),
    ]),
    el('div', { class: 'conn-insp-actions' }, [
      el('button', {
        type: 'button',
        class: 'tool-btn',
        text: 'Remove screw mount',
        onclick: () => callbacks.change(null),
      }),
    ]),
  ]);
  return section;
}
