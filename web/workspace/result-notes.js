import { motionHistory } from './motion-results.js';
import { glossaryButton } from './glossary-controls.js';
import { formatCount } from '../number-format.js';
import { el, icon } from './dom.js';
import { formatResultBodyName, resolveResultInstanceNames } from './results-explorer.js';
import { groupAssemblyParts, partBaseName } from './assembly.js';

const RESTRAINT_RE =
  /^(.+?)\s+may have unrestrained rigid-body motion \(([^)]+)\)(?:\s+(while contact is open))?\.$/i;

const BODY_TOKEN_RE = /^(.*?)\s*\((\d+)\)$/;

const ALL_SIX_DOFS = new Set([
  'translation x',
  'translation y',
  'translation z',
  'rotation about x',
  'rotation about y',
  'rotation about z',
]);

function abbreviateDof(raw) {
  const s = raw.trim().toLowerCase();
  const trans = /^translation\s+([xyz])$/.exec(s);
  if (trans) return `trans ${trans[1].toUpperCase()}`;
  const rot = /^rotation about\s+([xyz])$/.exec(s);
  if (rot) return `rot ${rot[1].toUpperCase()}`;
  return raw.trim();
}

/**
 * Parse a backend rigid-body restraint warning into structured part groups and DOFs.
 * Returns null if the warning string does not match the restraint-warning template.
 */
export function parseRestraintWarning(text) {
  const match = RESTRAINT_RE.exec(String(text ?? '').trim());
  if (!match) return null;
  const [, bodyListStr, dofStr, contactClause] = match;
  const rawDofs = dofStr.split(',').map((s) => s.trim()).filter(Boolean);
  const dofLower = new Set(rawDofs.map((s) => s.toLowerCase()));
  const allSix = ALL_SIX_DOFS.size === dofLower.size && [...ALL_SIX_DOFS].every((d) => dofLower.has(d));
  const shortDofs = rawDofs.map(abbreviateDof);

  const bodies = [];
  const partMap = new Map();
  for (const token of bodyListStr.split(',').map((s) => s.trim()).filter(Boolean)) {
    const parsed = BODY_TOKEN_RE.exec(token);
    const rawName = parsed ? parsed[1].trim() : token;
    const id = parsed ? Number(parsed[2]) : null;
    const partName = partBaseName(rawName);
    const entry = { partName, rawName, id, raw: token };
    bodies.push(entry);
    if (!partMap.has(partName)) partMap.set(partName, []);
    partMap.get(partName).push(entry);
  }

  const partGroups = [...partMap.entries()]
    .map(([partName, items]) => ({
      partName,
      items: items.sort((a, b) => (a.id ?? 0) - (b.id ?? 0)),
    }))
    .sort((a, b) => b.items.length - a.items.length || a.partName.localeCompare(b.partName));

  return {
    whileContactOpen: Boolean(contactClause),
    allSix,
    shortDofs,
    dofKey: allSix ? 'all6' : shortDofs.join(', '),
    bodies,
    partGroups,
    raw: String(text),
  };
}

// Both the Summary footer and Notes use these checks. Never mutate the saved run.
export function resultModelChecks(summary, physical) {
  const checks = [...(summary.model_checks ?? [])];
  const fit = summary.interference_fits?.[0];
  const motions = summary.prescribed_displacements ?? [];
  if (!fit && !motions.length) return checks;
  const add = (id, title, message, severity = 'warn') => {
    if (!checks.some(check => check.id === id)) checks.push({ id, title, message, severity });
  };
  const strength = physical?.layer_orientation?.properties?.yield_mpa ??
    (physical?.material?.strength_type === 'yield' ? physical.material.strength_mpa : null);
  const demand = summary.layer_indicators?.yield_demand?.value ??
    (strength > 0 ? 100 * summary.max_von_mises_mpa / strength : null);
  if (demand > 100 && !physical?.plasticity && !physical?.analysis?.plasticity &&
      !summary.plasticity_model && summary.max_equivalent_plastic_strain_percent == null) {
    add('motion-yield', 'Yield reference exceeded',
      'Stress exceeds the yield reference. This elastic run cannot show permanent deformation and may overstate the effort or grip.');
  }
  if (fit?.derived_estimates?.self_ejecting) add('fit-ejection', 'Pin retention',
    'The estimated outward push exceeds static friction. The pin may back out on its own.');
  if (fit?.engaged === false) add('fit-open', 'No contact detected', 'Check the bore size and engagement interval.');
  if (Number.isFinite(fit?.inner_bore_contraction_mm) && !fit.inner_bore_contraction_basis)
    add('legacy-bore', 'Inner radius estimate', 'This older run gives extra weight to shared mesh points in the inner radius estimate.', 'info');
  for (const pd of motions) {
    if (pd.curve?.length === 1) add('endpoint-' + pd.id, pd.id + ' motion history',
      'Only the final point was saved. A curve needs at least two increments with recorded effort and motion.', 'info');
    else if (pd.curve?.length > 1 && !motionHistory(pd)) add('history-' + pd.id, pd.id + ' motion history',
      'The saved history cannot be verified against the final reaction. Only the final effort is shown.');
  }
  return checks;
}

/**
 * Group raw summary/restraint warning strings by warning category so the UI shows
 * crisp maker-friendly summaries instead of walls of instance IDs.
 */
export function groupResultWarnings(warnings, { runCompleted = true, modelChecks = [] } = {}) {
  warnings = Array.isArray(warnings) ? warnings : [];
  const checks = Array.isArray(modelChecks) ? modelChecks : [];
  const checkMessages = new Set(checks.map((check) => check.message));
  const modelWarnings = [];

  const solverWarnings = [];
  const contactRestraintByDof = new Map();
  const hardRestraintByDof = new Map();

  for (const raw of warnings) {
    const text = String(raw ?? '').trim();
    if (!text || checkMessages.has(text)) continue;
    if (/small-deformation.*assumption|linear model does not predict post-yield|Large elastic strains:/i.test(text)) {
      modelWarnings.push(text);
      continue;
    }
    const parsed = parseRestraintWarning(text);
    if (!parsed) {
      solverWarnings.push(text);
      continue;
    }
    const bucketMap = parsed.whileContactOpen ? contactRestraintByDof : hardRestraintByDof;
    if (!bucketMap.has(parsed.dofKey)) {
      bucketMap.set(parsed.dofKey, {
        whileContactOpen: parsed.whileContactOpen,
        allSix: parsed.allSix,
        shortDofs: parsed.shortDofs,
        bodyByKey: new Map(),
      });
    }
    const bucket = bucketMap.get(parsed.dofKey);
    for (const body of parsed.bodies) {
      const key = body.id != null ? `id:${body.id}` : `raw:${body.raw}`;
      if (!bucket.bodyByKey.has(key)) bucket.bodyByKey.set(key, body);
    }
  }

  const groups = [];
  if (modelWarnings.length) groups.push({
    id: 'model-assumptions', kind: 'model-assumptions', severity: 'warn',
    title: 'Model assumptions', badge: `${modelWarnings.length}`,
    explanation: 'A simplifying choice may affect how you interpret this result. Compare a run with the relevant effect enabled where supported.',
    messages: modelWarnings, partGroups: [], dofChips: [],
  });
  for (const check of checks) groups.push({
    id: `model-${check.id}`, kind: 'model-assumptions', severity: check.severity,
    title: `Model assumptions · ${check.title}`,
    badge: check.tier === 'dominant' ? 'Dominant' : check.severity === 'high' ? 'High' : check.severity === 'warn' ? 'Check' : 'Note',
    explanation: check.message, messages: [], partGroups: [], dofChips: [],
    includeSelfWeight: check.id === 'self-weight' && check.included === false,
  });

  if (solverWarnings.length) {
    groups.push({
      id: 'solver-warnings',
      kind: 'solver',
      severity: 'warn',
      title: solverWarnings.length === 1 ? 'Solver warning' : `Solver warnings`,
      badge: `${solverWarnings.length}`,
      explanation: 'Recorded directly by the solver or post-processor for this run.',
      messages: solverWarnings,
      partGroups: [],
      dofChips: [],
    });
  }

  const toRestraintCards = (bucketMap, severity) => {
    for (const [dofKey, bucket] of bucketMap.entries()) {
      const bodies = [...bucket.bodyByKey.values()];
      const partMap = new Map();
      for (const b of bodies) {
        if (!partMap.has(b.partName)) partMap.set(b.partName, []);
        partMap.get(b.partName).push(b);
      }
      const partGroups = [...partMap.entries()]
        .map(([partName, items]) => ({
          partName,
          items: items.sort((a, b) => (a.id ?? 0) - (b.id ?? 0)),
        }))
        .sort((a, b) => b.items.length - a.items.length || a.partName.localeCompare(b.partName));

      const count = bodies.length;
      const bodyWord = count === 1 ? 'body' : 'bodies';
      const title = bucket.whileContactOpen
        ? (bucket.allSix ? 'Held only by contact' : 'Contact-dependent restraint')
        : 'Unrestrained rigid-body motion';
      const explanation = bucket.whileContactOpen
        ? (runCompleted
            ? 'Pre-solve check: these parts are not rigidly bonded or directly supported. Because this run converged, contact and friction held them in place — verify Connections if any should have been bonded.'
            : 'These parts are not rigidly bonded or anchored. If contact opens or fails to clamp them, the solver may not converge.')
        : 'These parts lack hard supports or bonded ties along the listed directions.';

      groups.push({
        id: `${bucket.whileContactOpen ? 'contact' : 'hard'}-${dofKey}`,
        kind: bucket.whileContactOpen ? 'contact-restraint' : 'hard-restraint',
        severity,
        title,
        badge: `${count} ${bodyWord}`,
        explanation,
        messages: [],
        partGroups,
        dofChips: bucket.allSix ? [] : bucket.shortDofs,
      });
    }
  };

  toRestraintCards(hardRestraintByDof, 'warn');
  toRestraintCards(contactRestraintByDof, runCompleted ? 'info' : 'warn');

  return groups;
}

/** Concise 1-line summary for the Summary drawer callout button (active warnings only). */
export function summarizeWarningsLine(warnings, options = {}) {
  const active = groupResultWarnings(warnings, options).filter((g) => g.severity !== 'info');
  if (!active.length) return '';
  if (active.length === 1) {
    const g = active[0];
    return `${g.title} · ${g.badge}`;
  }
  return `${formatCount(active.length)} active warning groups`;
}

/** Compact plain-text summary for Setup pre-submit prompt and Setup ledger snapshot. */
export function formatRestraintWarningsSummary(warnings) {
  const groups = groupResultWarnings(warnings, { runCompleted: false });
  return groups.map((g) => {
    if (g.messages.length) return g.messages.join(' ');
    const partsText = g.partGroups.map((pg) => `${pg.partName} (${pg.items.length})`).join(', ');
    const dofsText = g.dofChips.length ? ` [${g.dofChips.join(', ')}]` : '';
    return `${g.title} (${g.badge})${dofsText}: ${partsText}`;
  });
}

const NOTE_CATEGORIES = [
  {
    id: 'supports',
    label: 'Supports & contacts',
    match: /fixed faces|bore|wall-normal|restraint|support|contact|assembly with saved|couples \d+ surface nodes/i,
  },
  {
    id: 'loads',
    label: 'Loads & equilibrium',
    match: /load|weight|small-deformation|large-deflection|static equilibrium|static calculation|reaction balance/i,
  },
  {
    id: 'material',
    label: 'Material & layers',
    match: /material|elastic|plastic|yield|layer|print-bed|tds|poisson|infill|per-instance assignment|perimeters|skins|hollowed export|gyroid/i,
  },
  {
    id: 'results',
    label: 'Stress display & mesh',
    match: /stress peak|stress colors|mesh|integration-point|element-mean/i,
  },
];

/** Collapse repeated print notes using the same distinct-part identity as Setup. */
export function groupBodyPrintNotes(notes, instances = []) {
  const parts = new Map();
  let index = 0;
  for (const [label, members] of groupAssemblyParts(instances.filter((item) => item.name))) {
    const part = { key: index++, label };
    for (const member of members) parts.set(member.id, part);
  }
  const grouped = new Map();
  const result = [];
  for (const raw of notes) {
    const text = String(raw ?? '').trim();
    if (!text) continue;
    const match = /^Body (\d+):\s*(perimeters and skins|dense outer walls|the hollowed export's wall|experimental gyroid wall-support)(.*)$/i.exec(text);
    if (!match) { result.push({ text, instanceIds: [] }); continue; }
    const id = Number(match[1]);
    const part = parts.get(id) ?? { key: `body-${id}`, label: `Body ${id}` };
    const message = match[2] + match[3];
    // Mesh sampling can change the displayed shell percentage across copies.
    // Preserve the observed range; do not merge other numerical differences.
    const share = /^(?:perimeters and skins are|dense outer walls and top\/bottom skins occupy) about (\d+)%/i.exec(message);
    const signature = share ? message.replace(/about \d+%/, 'about {share}%') : message;
    const key = JSON.stringify([part.key, signature]);
    let item = grouped.get(key);
    if (!item) {
      item = { text: `${part.label}: ${message}`, instanceIds: [], shares: [], message, label: part.label };
      grouped.set(key, item);
      result.push(item);
    }
    if (!item.instanceIds.includes(id)) item.instanceIds.push(id);
    if (share) {
      item.shares.push(Number(share[1]));
      const low = Math.min(...item.shares), high = Math.max(...item.shares);
      item.text = `${item.label}: ${item.message.replace(/about \d+%/, `about ${low === high ? low : `${low}–${high}`}%`)}`;
    }
  }
  return result;
}

/** Group saved notes into categories after collapsing repeated part instances. */
export function groupInterpretabilityNotes(notes, { instances = [] } = {}) {
  if (!Array.isArray(notes) || !notes.length) return [];
  const buckets = new Map(NOTE_CATEGORIES.map((c) => [c.id, { ...c, items: [] }]));
  const general = { id: 'general', label: 'General', items: [] };

  for (const item of groupBodyPrintNotes(notes, instances)) {
    const hit = NOTE_CATEGORIES.find((cat) => cat.match.test(item.text));
    if (hit) buckets.get(hit.id).items.push(item);
    else general.items.push(item);
  }

  const result = [...buckets.values()].filter((b) => b.items.length > 0);
  if (general.items.length) result.push(general);
  return result;
}

/**
 * Dedicated right-rail drawer: "Notes & warnings".
 * Presents grouped solver/restraint warnings (with part-level grouping & 3D body links)
 * alongside categorized interpretability notes & modeling assumptions.
 */
export function createResultNotesDrawer(root, callbacks) {
  let lastRunId = null;

  return {
    render(state) {
      const run = state.run;
      const summary = run?.summary;
      const runId = run?.receipt?.id ?? null;
      const runChanged = runId !== lastRunId;
      lastRunId = runId;

      if (run?.loading) {
        root.replaceChildren(el('p', { class: 'hint', text: 'Loading run…' }));
        return;
      }

      if (!summary) {
        root.replaceChildren(
          run?.error
            ? el('p', { class: 'hint error-text', text: `Could not load run: ${run.error}` })
            : el('p', { class: 'hint', text: 'Open a completed run to review warnings and interpretability notes.' }),
        );
        return;
      }

      const runCompleted = run?.receipt?.state === 'complete' || Boolean(summary);
      const modelChecks = resultModelChecks(summary, run?.receipt?.physical);
      const allWarningGroups = groupResultWarnings(summary.warnings ?? [], { runCompleted, modelChecks });
      const activeWarnings = allWarningGroups.filter((g) => g.severity !== 'info');
      const preSolveChecks = allWarningGroups.filter((g) => g.severity === 'info' && g.kind !== 'model-assumptions');
      const modelNotes = allWarningGroups.filter((g) => g.severity === 'info' && g.kind === 'model-assumptions');
      const diagnosticMessages = new Set([...modelChecks.map((check) => check.message), ...(summary.warnings ?? [])]);
      const instances = run?.assemblyInstances ?? run?.setupModel?.assembly?.instances ??
        (state.geometry?.model_id && state.geometry.model_id === run?.receipt?.model_id ? state.model?.assembly?.instances : null) ?? [];
      const noteGroups = groupInterpretabilityNotes((summary.notes ?? []).filter((note) => !diagnosticMessages.has(note)), { instances });
      const nameMap = resolveResultInstanceNames(state);
      const canInspectBody = Boolean(summary.assembly?.instances?.length && callbacks.inspectResultBody);

      function renderNote(item) {
        const row = el('li', {}, [item.text]);
        if (!item.instanceIds.length) return row;
        const list = el('div', { class: 'result-note-body-list' });
        const details = el('details', { class: 'result-note-bodies' }, [
          el('summary', {
            class: 'summary-jump-icon',
            title: `Show affected bodies (${formatCount(item.instanceIds.length)})`,
            'aria-label': `Show affected bodies for ${item.label} (${formatCount(item.instanceIds.length)})`,
            onpointerenter: () => callbacks.previewResultInstance?.(item.instanceIds),
            onpointerleave: () => callbacks.previewResultInstance?.(null),
            onfocus: () => callbacks.previewResultInstance?.(item.instanceIds),
            onblur: () => callbacks.previewResultInstance?.(null),
          }, [icon('boxes', { size: 12 })]),
          list,
        ]);
        // Build the body links only when the list is opened.
        details.addEventListener('toggle', () => {
          if (!details.open || list.childElementCount) return;
          for (const id of item.instanceIds) {
            const label = formatResultBodyName(id, nameMap);
            list.append(canInspectBody ? el('button', {
              type: 'button', class: 'text-button result-warn-body-btn',
              onclick: () => callbacks.inspectResultBody(id),
              onpointerenter: () => callbacks.previewResultInstance?.(id),
              onpointerleave: () => callbacks.previewResultInstance?.(null),
              onfocus: () => callbacks.previewResultInstance?.(id),
              onblur: () => callbacks.previewResultInstance?.(null),
            }, [label, icon('arrow-up-right', { size: 11 })]) : el('span', { text: label }));
          }
        });
        row.append(' ', details);
        return row;
      }

      function renderWarningCard(group) {
        const card = el('section', {
          class: `result-warn-card is-${group.severity}`,
        });
        card.append(
          el('div', { class: 'result-warn-head' }, [
            el('span', { class: 'result-warn-title' }, [
              icon('triangle-exclamation-point', { size: 14 }),
              group.title,
            ]),
            el('span', { class: 'result-warn-badge', text: group.badge }),
          ]),
          el('p', { class: 'result-warn-desc', text: group.explanation }),
        );
        if (group.includeSelfWeight && callbacks.copyWithSelfWeight) card.append(
          el('button', {
            type: 'button', class: 'tool-btn', disabled: state.copyBusy === true ? '' : null,
            onclick: () => callbacks.copyWithSelfWeight(),
          }, [icon('copy-plus', { size: 13 }), 'Copy to draft with self-weight']),
        );

        if (group.dofChips.length) {
          card.append(
            el('div', { class: 'result-warn-chips' },
              group.dofChips.map((chip) => el('span', { class: 'result-dof-chip', text: chip })),
            ),
          );
        }

        if (group.messages.length) {
          card.append(
            el('ul', { class: 'result-notes' },
              group.messages.map((msg) => el('li', { text: msg })),
            ),
          );
        }

        if (group.partGroups.length) {
          const partsSummaryText = group.partGroups
            .map((pg) => `${pg.partName} (${pg.items.length})`)
            .join(' · ');
          const partDetails = el('details', { class: 'result-warn-parts' }, [
            el('summary', { text: `Affected parts: ${partsSummaryText}` }),
            ...group.partGroups.map((pg) =>
              el('div', { class: 'result-warn-part-group' }, [
                el('div', { class: 'result-warn-part-name', text: `${pg.partName} (${formatCount(pg.items.length)})` }),
                el('div', { class: 'result-warn-body-chips' },
                  pg.items.map((item) => {
                    const label = item.id != null ? formatResultBodyName(item.id, nameMap) : item.raw;
                    if (canInspectBody && item.id != null) {
                      return el('button', {
                        type: 'button',
                        class: 'text-button summary-body-link result-warn-body-btn',
                        onclick: () => callbacks.inspectResultBody(item.id),
                        onpointerenter: () => callbacks.previewResultInstance?.(item.id),
                        onpointerleave: () => callbacks.previewResultInstance?.(null),
                      }, [label, icon('arrow-up-right', { size: 11 })]);
                    }
                    return el('span', { class: 'result-dof-chip', text: label });
                  }),
                ),
              ]),
            ),
          ]);
          card.append(partDetails);
        }
        return card;
      }

      const children = [];

      // ---- Section 1: Active warnings & important caveats ----
      children.push(el('div', { class: 'result-section-label', text: 'Warnings & caveats' }));
      if (!activeWarnings.length) {
        children.push(
          el('div', { class: 'result-notes-ok' }, [
            icon('check', { size: 14 }),
            el('span', { text: 'No active warnings or solver caveats recorded for this run.' }),
          ]),
        );
      } else {
        for (const group of activeWarnings) children.push(renderWarningCard(group));
      }

      if (summary.prescribed_displacements?.length) {
        children.push(el('p', { class: 'hint' }, [
          'The prescribed faces move as specified. Check their coupling and what holds the rest of the part. ',
          glossaryButton('Motion coupling', 'motion-coupling'), glossaryButton('Motion history', 'motion-history'),
        ]));
        if (summary.prescribed_displacements.some(m => m.coupling === 'rigid')) {
          children.push(el('p', { class: 'hint', text: 'Weak springs stabilize the five remaining rigid motions numerically. They do not represent a physical grip.' }));
        }
      }
      if (summary.interference_fits?.length) {
        children.push(el('p', { class: 'hint' }, [
          'The virtual bore stays rigid. Friction enters the resistance estimates after seating. Peak entry force is unknown. A flexible housing could give a looser fit. ',
          glossaryButton('Virtual bore', 'virtual-bore'), glossaryButton('Sliding and breakaway', 'fit-friction'),
        ]));
      }

      // ---- Section 2: Interpretability notes (including Pre-solve checks) ----
      if (preSolveChecks.length || modelNotes.length || noteGroups.length) {
        children.push(el('div', { class: 'result-section-label', text: 'Interpretability notes' }));
        if (modelNotes.length) children.push(
          el('details', { class: 'result-disclosure result-note-group' }, [
            el('summary', { text: `Model assumptions (${formatCount(modelNotes.length)})` }),
            ...modelNotes.map(renderWarningCard),
          ]),
        );
        if (preSolveChecks.length) {
          children.push(
            el('details', { class: 'result-disclosure result-note-group' }, [
              el('summary', { text: `Pre-solve checks (${formatCount(preSolveChecks.length)})` }),
              el('div', { class: 'result-presolve-list' }, preSolveChecks.map(renderWarningCard)),
            ]),
          );
        }
        for (const group of noteGroups) {
          const details = el('details', {
            class: 'result-disclosure result-note-group',
          }, [
            el('summary', { text: `${group.label} (${formatCount(group.items.length)})` }),
            el('ul', { class: 'result-notes' }, group.items.map(renderNote)),
          ]);
          children.push(details);
        }
      }

      if (runChanged) root.scrollTop = 0;
      root.replaceChildren(...children);
    },
  };
}
