import { formatCount, formatNumber } from '../number-format.js';
import { el, icon } from './dom.js';
import { partBaseName } from './assembly.js';
import { formatArea } from './state.js';
import { connectionGestureItems } from './assembly-connections.js';
import { connectionBehavior, frictionEditor, frictionPresetById } from './assembly-contact.js';
import { fitEditor } from './contact-fit.js';
import { requestConnectionGroupSettings } from './connection-group-dialog.js';
import {
  CONNECTION_BEHAVIOR_INTENT,
  CONNECTION_GROUP_COLORS,
  asConnectionPair,
  buildPartPairGroups,
  connectionGroupSettings,
  connectionGroupSettingsIssue,
  formatGroupSummary,
  formatPairShortLabel,
  matchingRolePairs,
  nearestPairForFaceHit,
  nextGroupColor,
  pairFaceIds,
  pairKey,
  projectConnections,
  sameAreaPairsInGroup,
  splitGroupByFaceRole,
} from './connection-groups.js';
import {
  DEFAULT_PRELOAD_BASIS,
  FASTENER_BUCKET_META,
  FASTENER_NOMINAL_SIZES,
  RECEIVER_ROLE_LABELS,
  allocateBatchPrefix,
  applyFastenersToConnections,
  buildFastenerRecordsFromPreview,
  computeFastenerEditorOverlay,
  connectedCylinderFaces,
  connectionFasteners,
  createBatchEditorState,
  formatFaceGroup,
  parseFaceIdList,
  summarizeFasteners,
  toggleFaceGroupInBucket,
} from './assembly-fasteners.js';
import { createLayerWindowState, DEFAULT_ROW_BATCH, positionOverflowMenu } from './layer-window.js';

/**
 * Translate a structured role-conflict record (saved-pair rule output or a
 * backend candidate token like `shared_face_conflict`, `cylindrical_face_reuse`,
 * `opposing_body_directions`, `tie_cycle`) into a plain-English cause plus
 * an actionable next step. The underlying record is never modified; only the
 * presentation in this window is translated.
 * @param {{conflictingUse?: string, correction?: string|null, reason?: string|null}|null} conflict
 * @returns {{cause: string, step: string}|null}
 */
export function describeRoleConflict(conflict) {
  if (!conflict) return null;
  const use = conflict.conflictingUse ?? '';
  const text = `${use} ${conflict.reason ?? ''} ${conflict.correction ?? ''}`;
  if (/tie group/i.test(text)) {
    return {
      cause: 'Two glued joints try to share this surface while anchoring to different partners with different tolerances.',
      step: 'Use this face as the reference side of both glued joints, match their direction and tolerance, or split the shared face into separate patches.',
    };
  }
  if (/tie cycle|tie_cycle/i.test(text)) {
    return {
      cause: 'The glued joints between these bodies form a closed loop, so no side can be listed first everywhere in the loop.',
      step: 'Remove or dismiss one joint from the loop, or reverse one connection, so the joints form a chain instead of a cycle.',
    };
  }
  if (/opposing_body_directions|opposing primary\/secondary/i.test(text)) {
    return {
      cause: 'Shared faces force the same two bodies to connect in opposite directions at once.',
      step: 'Keep one connection direction per pair of bodies: reverse one of the conflicting joints, or split the conflicting mating faces.',
    };
  }
  if (/cylindrical_face_reuse|Cylindrical [Ff]ace/i.test(text)) {
    return {
      cause: 'A round (cylindrical) surface is being reused across multiple connections.',
      step: 'A cylindrical surface can anchor only one connection. Keep the one you want, or split the cylindrical face into separate patches if you need more joints there.',
    };
  }
  if (/shared_face_conflict|shared/i.test(text)) {
    return {
      cause: 'The same mating face appears in several candidate connections at once.',
      step: 'Keep the connection you want and dismiss the extras, or split the mating face so each connection has its own patch.',
    };
  }
  if (/already primary|is (primary|secondary) in (bonded|contact) pair/i.test(text)) {
    return {
      cause: 'One CAD face is used on conflicting sides of overlapping connections.',
      step: 'Keep this face on the reference (first) side of every connection that shares it, or split the face into separate patches.',
    };
  }
  return {
    cause: conflict.reason || 'Conflicting reference/mating sides across overlapping connections.',
    step: conflict.correction || 'Review the overlapping connections and keep one role per shared face.',
  };
}

function roleConflictText(conflict) {
  const described = describeRoleConflict(conflict);
  return described ? `${described.cause} Next step: ${described.step}` : '';
}

/**
 * Illustrator-Layers-style right-side Connections Window.
 * Owns group/pair hierarchy, visibility/solo toggles, drag-and-drop reassignment,
 * two-way 3D selection/hover sync, and the floating input window.
 */
export function createConnectionsWindow(root, editorRoot, callbacks) {
  let currentModel = null;
  let currentPhysical = null;
  let currentOrganization = null;
  let currentProjection = null;

  // Ephemeral UI / presentation state (never persisted to physical solver records).
  // ui owns the shared layer-window vocabulary: ui.expanded (groups),
  // ui.hidden (groups), ui.rowLimits (per-group batch limits), ui.solo
  // (null | { kind: 'group', id } | { kind: 'pair', key }), ui.peek, and
  // ui.neutralClay; hiddenPairKeys stays window-specific.
  let open = false;
  let collapsed = false;
  let filter = 'all'; // all | unreviewed | contact | bonded | conflicts | dismissed
  let query = '';
  let activeGroupId = null;
  let selectedPairKeys = new Set();
  const ui = createLayerWindowState();
  let hiddenPairKeys = new Set();
  let hoveredGroupId = null;
  let hoveredPairKey = null;
  let diagnosticPrimaryFaces = null; // null | { faceIds: number[], color: string }
  let manualPickMode = false;
  let manualPrimaryRef = null;
  let confirmResetPending = false;
  let renamingGroupId = null;
  let dragPairKeys = [];
  let lastModelId = null;
  let editorDismissed = false;
  let fastenerEditor = null;
  let fastenerPreviewToken = 0;

  function closeEditor() {
    const focusedRow = root.querySelector('.conn-row.is-selected');
    editorDismissed = true;
    activeGroupId = null;
    selectedPairKeys.clear();
    diagnosticPrimaryFaces = null;
    manualPickMode = false;
    manualPrimaryRef = null;
    fastenerEditor = null;
    fastenerPreviewToken += 1;
    render();
    syncOverlay();
    (focusedRow?.isConnected ? focusedRow : root.querySelector('.conn-row'))?.focus();
  }

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (!open || !ui.closeOverflowOnEscape()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, { capture: true });

  function clearEphemeralForModelChange() {
    editorDismissed = false;
    activeGroupId = null;
    selectedPairKeys.clear();
    ui.reset();
    hiddenPairKeys.clear();
    hoveredGroupId = null;
    hoveredPairKey = null;
    diagnosticPrimaryFaces = null;
    manualPickMode = false;
    manualPrimaryRef = null;
    fastenerEditor = null;
    fastenerPreviewToken += 1;
    confirmResetPending = false;
    renamingGroupId = null;
    ui.hideOverflow();
  }

  function applyMutation(nextConnections, nextOrganization) {
    callbacks.updateConnections(nextConnections, nextOrganization);
  }

  function currentConnections() {
    return currentPhysical?.connections ?? [];
  }

  function cloneOrganization() {
    return structuredClone(
      currentProjection?.organization ?? { groups: [], dismissed_pairs: [] },
    );
  }

  function findPairEntry(key) {
    if (!currentProjection) return null;
    const group = currentProjection.pairToGroup.get(key);
    if (group) return group.pairs.find((item) => item.key === key) ?? null;
    return currentProjection.dismissed.find((item) => item.key === key) ?? null;
  }

  function allEntries() {
    if (!currentProjection) return [];
    return [
      ...currentProjection.groups.flatMap((g) => g.pairs),
      ...currentProjection.dismissed,
    ];
  }

  function ensureValidSelection() {
    if (!currentProjection) return;
    const known = new Set(allEntries().map((item) => item.key));
    for (const key of [...selectedPairKeys]) {
      if (!known.has(key)) selectedPairKeys.delete(key);
    }
    if (activeGroupId && activeGroupId !== 'dismissed') {
      if (!currentProjection.groups.some((g) => g.id === activeGroupId)) {
        activeGroupId = null;
      }
    }
    if (ui.solo?.kind === 'group' && !currentProjection.groups.some((g) => g.id === ui.solo.id)) {
      ui.solo = null;
    }
    if (ui.solo?.kind === 'pair' && !known.has(ui.solo.key)) {
      ui.solo = null;
    }
  }

  /**
   * Build the structured overlay descriptor sent to `viewer.setConnectionOverlay(...)`.
   */
  function computeOverlay() {
    if (!open || !currentModel?.assembly || !currentProjection) return null;

    const proj = currentProjection;
    const patches = [];
    let primaryOutlines = diagnosticPrimaryFaces ? { ...diagnosticPrimaryFaces } : null;

    const visibleGroups = proj.groups.filter((g) => groupMatchesFilter(g));
    const singleSelectedKey = selectedPairKeys.size === 1 ? [...selectedPairKeys][0] : null;
    const singleSelectedEntry = singleSelectedKey ? findPairEntry(singleSelectedKey) : null;

    // Show subtle primary-face diagnostic outline when inspecting a single pair.
    if (!primaryOutlines && singleSelectedEntry) {
      const owner = proj.pairToGroup.get(singleSelectedKey);
      primaryOutlines = {
        faceIds: [singleSelectedEntry.pair.primaryFaceRef.face_id],
        color: owner?.color ?? '#38bdf8',
      };
    }

    // Fastener batch editor overlay: isolate active body, ghost unrelated bodies
    // (e.g. R-Arm while editing L-Arm), and outline the active mating footprint.
    if (fastenerEditor) {
      return computeFastenerEditorOverlay(currentModel, fastenerEditor);
    }

    // Manual pick first-face preview
    if (manualPrimaryRef) {
      patches.push({
        faceIds: [manualPrimaryRef.face_id],
        color: '#20d6a8',
        opacityFront: 0.92,
        opacityBack: 0.45,
        emphasized: true,
      });
    }

    // Focus vs. Overview hierarchy:
    // - Overview (nothing hovered/selected/focused/soloed): show all visible groups cleanly
    //   at solid front-only tint (opacityBack = 0) so every group is distinct on neutral clay
    //   with zero multi-group X-ray clutter.
    // - Focus (a group or pair is hovered, selected, active, or soloed): the focused patches
    //   pop with full two-pass depth-aware X-ray + Peek ghosting, while background groups
    //   recede to a calm depth-tested context tint (opacityBack = 0).
    const hasFocus = Boolean(
      ui.solo ||
      hoveredGroupId ||
      hoveredPairKey ||
      selectedPairKeys.size > 0 ||
      (activeGroupId && activeGroupId !== 'dismissed'),
    );

    const activePatchFaceIds = new Set();
    const participatingBodies = new Set();

    for (const group of visibleGroups) {
      if (ui.solo) {
        if (ui.solo.kind === 'group' && ui.solo.id !== group.id) continue;
        if (ui.solo.kind === 'pair' && !group.pairs.some((p) => p.key === ui.solo.key)) continue;
      } else if (ui.hidden.has(group.id)) {
        continue;
      }

      const regularFaces = [];
      const emphasizedFaces = [];
      const isHoveredGroup = hoveredGroupId === group.id;
      const isActiveGroup = activeGroupId === group.id && selectedPairKeys.size === 0 && !hoveredGroupId && !hoveredPairKey;

      for (const entry of group.pairs) {
        if (ui.solo?.kind === 'pair' && ui.solo.key !== entry.key) continue;
        if (!ui.solo && hiddenPairKeys.has(entry.key)) continue;
        if (!pairMatchesSearch(entry, group)) continue;

        const isSelected = selectedPairKeys.has(entry.key);
        const isHovered = hoveredPairKey === entry.key;
        const faceId = entry.footprintFaceId;

        if (isSelected || isHovered || isHoveredGroup || isActiveGroup || ui.solo) {
          emphasizedFaces.push(faceId);
          activePatchFaceIds.add(faceId);
          participatingBodies.add(entry.pair.primaryFaceRef.instance_id);
          participatingBodies.add(entry.pair.secondaryFaceRef.instance_id);
        } else {
          regularFaces.push(faceId);
        }
      }

      const isUnreviewed = group.behavior === 'unreviewed';
      if (regularFaces.length) {
        patches.push({
          faceIds: regularFaces,
          color: group.color,
          opacityFront: hasFocus
            ? (isUnreviewed ? 0.14 : 0.22)
            : (isUnreviewed ? 0.48 : 0.88),
          opacityBack: hasFocus ? 0 : (isUnreviewed ? 0.12 : 0.22),
          emphasized: false,
        });
      }
      if (emphasizedFaces.length) {
        patches.push({
          faceIds: emphasizedFaces,
          color: group.color,
          opacityFront: isUnreviewed ? 0.72 : 0.94,
          opacityBack: isUnreviewed ? 0.22 : 0.36,
          emphasized: true,
        });
      }
    }

    // Highlight hovered or selected dismissed pair if any
    for (const entry of proj.dismissed) {
      if (selectedPairKeys.has(entry.key) || hoveredPairKey === entry.key || ui.solo?.key === entry.key) {
        patches.push({
          faceIds: [entry.footprintFaceId],
          color: '#94a3b8',
          opacityFront: 0.7,
          opacityBack: 0.25,
          emphasized: true,
        });
        activePatchFaceIds.add(entry.footprintFaceId);
      }
    }

    // Auto-ghosting for buried-pocket peek-through:
    // - On Solo (Alt+Eye): ghost all bodies not participating AND ghost outer shell of
    //   enclosing bodies (all faces on non-mating areas) so buried pockets are directly clickable.
    // - On hovering/targeting a specific group or pair: ghost the enclosing bracket faces
    //   (keeping active mating footprint faces solid & clickable!).
    let ghostFaceIds = [];
    const shouldGhost = Boolean(
      ui.solo ||
      (ui.peek && (
        hoveredGroupId ||
        hoveredPairKey ||
        selectedPairKeys.size > 0 ||
        (activeGroupId && activeGroupId !== 'dismissed')
      )),
    );
    if (shouldGhost && activePatchFaceIds.size > 0) {
      // Determine which bodies are enclosing/outer shells vs non-participating:
      // In Solo mode: ghost every non-mating face across all bodies except primary bars if needed,
      // or ghost all faces not in activePatchFaceIds on bodies whose faces enclose the patches.
      if (ui.solo) {
        ghostFaceIds = currentModel.faces
          .filter((face) => !activePatchFaceIds.has(face.id))
          .map((face) => face.id);
      } else {
        // Ghost bodies that own the active footprint faces (so you see through the bracket
        // walls right into its internal socket faces AND can click buried back-of-slot faces!).
        const footprintBodies = new Set();
        for (const faceId of activePatchFaceIds) {
          const face = proj.facesById.get(faceId);
          if (face) footprintBodies.add(face.instance_id);
        }
        ghostFaceIds = currentModel.faces
          .filter((face) => footprintBodies.has(face.instance_id) && !activePatchFaceIds.has(face.id))
          .map((face) => face.id);
      }
    }

    return {
      patches,
      primaryOutlines,
      ghostFaceIds,
      ghostOpacity: ui.solo ? 0.12 : 0.18,
    };
  }

  function syncOverlay() {
    callbacks.setOverlay(computeOverlay());
  }

  // --- Filtering helpers ------------------------------------------------
  function groupMatchesFilter(group) {
    if (filter === 'dismissed') return false;
    if (filter === 'unreviewed' && group.unreviewedPairs.length === 0) return false;
    if (filter === 'bonded' && group.bondedCount === 0) return false;
    if (filter === 'contact' && group.contactCount === 0) return false;
    if (filter === 'conflicts' && !group.sharedFaceIds.length && !group.adjacentMixedCount && !group.roleConflictCount) return false;
    if (!query.trim()) return true;
    const q = query.trim().toLowerCase();
    if (group.name.toLowerCase().includes(q)) return true;
    return group.pairs.some((entry) => pairMatchesSearch(entry, group));
  }

  function pairMatchesSearch(entry, group = null) {
    if (!query.trim()) return true;
    const q = query.trim().toLowerCase();
    if (group?.name.toLowerCase().includes(q)) return true;
    const label = formatPairShortLabel(entry, currentProjection).toLowerCase();
    const instA = currentProjection?.instanceById?.get(entry.pair.primaryFaceRef.instance_id);
    const instB = currentProjection?.instanceById?.get(entry.pair.secondaryFaceRef.instance_id);
    const baseA = instA ? partBaseName(instA.name).toLowerCase() : '';
    const baseB = instB ? partBaseName(instB.name).toLowerCase() : '';
    return label.includes(q) || baseA.includes(q) || baseB.includes(q) || entry.key.includes(q);
  }

  // --- Group & Pair Mutations (Homogeneous Groups) ----------------------
  /**
   * Apply a uniform behavior/template to a list of pair keys inside `connections`.
   */
  function applySettingsToPairKeys(keys, behavior, templatePair = null) {
    const keySet = new Set(keys);
    const remaining = currentConnections().filter((pair) => !keySet.has(pairKey(pair)));
    if (behavior === 'unreviewed' || behavior === 'dismissed') {
      return remaining;
    }
    const added = [];
    for (const key of keys) {
      const entry = findPairEntry(key);
      if (!entry) continue;
      added.push(asConnectionPair(entry.pair, behavior, templatePair));
    }
    return [...remaining, ...added];
  }

  function setGroupBehavior(groupId, nextBehavior) {
    const group = currentProjection?.groups.find((g) => g.id === groupId);
    if (!group) return;
    const org = cloneOrganization();
    if (nextBehavior === 'dismissed') {
      const keys = group.pairs.map((p) => p.key);
      const nextConnections = applySettingsToPairKeys(keys, 'dismissed');
      org.groups = org.groups.filter((g) => g.id !== groupId);
      org.dismissed_pairs = [...new Set([...org.dismissed_pairs, ...keys])];
      activeGroupId = org.groups[0]?.id ?? null;
      selectedPairKeys.clear();
      applyMutation(nextConnections, org);
      return;
    }
    const existing = connectionGroupSettings(group);
    const friction = frictionPresetById(group.recommendedPresetId) ?? { mode: 'frictionless' };
    const settings = existing?.behavior === nextBehavior ? existing
      : nextBehavior === 'contact' ? { behavior: 'contact', parameters: { friction, fit: { mode: 'as_modeled' } } }
      : nextBehavior === 'bonded' ? { behavior: 'bonded', parameters: { position_tolerance_mm: 0.05 } }
      : null;
    const issue = settings && connectionGroupSettingsIssue(settings, group.pairs);
    if (issue) {
      callbacks.toast?.(issue, 'error');
      return;
    }
    org.groups.find((g) => g.id === groupId).settings = settings;
    const keys = group.pairs.map((p) => p.key);
    const nextConnections = applySettingsToPairKeys(keys, nextBehavior, settings);
    applyMutation(nextConnections, org);
  }

  function updateGroupContactParameter(groupId, paramName, paramValue) {
    const group = currentProjection?.groups.find((g) => g.id === groupId);
    if (!group) return;
    const keySet = new Set(group.pairs.map((p) => p.key));
    const org = cloneOrganization();
    const settings = connectionGroupSettings(group);
    if (settings?.behavior === 'contact') {
      const next = { ...settings, parameters: { ...settings.parameters, [paramName]: paramValue } };
      const issue = connectionGroupSettingsIssue(next, group.pairs);
      if (issue) {
        callbacks.toast?.(issue, 'error');
        return;
      }
      org.groups.find((g) => g.id === groupId).settings = next;
    } else if (connectionGroupSettingsIssue({ behavior: 'contact', parameters: { [paramName]: paramValue } }, group.pairs)) {
      callbacks.toast?.('Use a group with compatible face geometry for this fit.', 'error');
      return;
    }
    const nextConnections = currentConnections().map((pair) => {
      if (!keySet.has(pairKey(pair)) || pair.behavior !== 'contact') return pair;
      return {
        ...pair,
        parameters: {
          ...pair.parameters,
          [paramName]: paramValue,
        },
      };
    });
    applyMutation(nextConnections, org);
  }

  function movePairsToGroup(keys, targetGroupId) {
    if (!keys.length || !currentProjection) return;
    const org = cloneOrganization();
    const keySet = new Set(keys);

    // Remove moved keys from all existing groups and dismissed list.
    for (const g of org.groups) {
      g.pair_keys = g.pair_keys.filter((k) => !keySet.has(k));
    }
    org.dismissed_pairs = org.dismissed_pairs.filter((k) => !keySet.has(k));

    if (targetGroupId === 'dismissed') {
      org.dismissed_pairs.push(...keys);
      org.groups = org.groups.filter((g) => g.pair_keys.length || g.custom || g.settings);
      const nextConnections = applySettingsToPairKeys(keys, 'dismissed');
      selectedPairKeys.clear();
      applyMutation(nextConnections, org);
      return;
    }

    const destProjected = currentProjection.groups.find((g) => g.id === targetGroupId);
    const destOrg = org.groups.find((g) => g.id === targetGroupId);
    if (!destOrg || !destProjected) return;

    const settings = connectionGroupSettings(destProjected);
    if (!settings) {
      callbacks.toast?.(`Define settings for ${destOrg.name} before moving pairs into it.`, 'error');
      return;
    }
    const issue = connectionGroupSettingsIssue(settings, keys.map(findPairEntry).filter(Boolean));
    if (issue) {
      callbacks.toast?.(issue, 'error');
      return;
    }
    destOrg.settings = settings;
    destOrg.pair_keys.push(...keys);
    destOrg.custom = true;
    org.groups = org.groups.filter((g) => g.pair_keys.length || g.custom || g.settings);

    const { behavior } = settings;
    const nextConnections = applySettingsToPairKeys(keys, behavior, settings);
    activeGroupId = targetGroupId;
    ui.expanded.add(targetGroupId);
    applyMutation(nextConnections, org);
    callbacks.toast?.(
      `Moved ${keys.length} ${keys.length === 1 ? 'connection' : 'connections'} to ${destOrg.name} (${behavior === 'contact' ? 'push-only contact' : 'bonded'}).`,
    );
  }

  function createCustomGroup(seedKeys = []) {
    if (!currentProjection) return;
    const entries = seedKeys.map(findPairEntry).filter(Boolean);
    const first = entries[0];
    const sourceGroup = first && currentProjection.pairToGroup.get(first.key);
    const model = currentModel;
    requestConnectionGroupSettings({
      entries,
      name: sourceGroup ? `${sourceGroup.name} (split)` : '',
      save(name, settings) {
        if (open && currentModel === model) saveCustomGroup(seedKeys, name, settings);
      },
    });
  }

  function saveCustomGroup(seedKeys, name, settings) {
    const org = cloneOrganization();
    const existingIds = new Set(org.groups.map((g) => g.id));
    let idIndex = 1;
    while (existingIds.has(`custom-${idIndex}`)) idIndex += 1;
    const id = `custom-${idIndex}`;
    const color = nextGroupColor(org.groups.map((g) => g.color));

    const keySet = new Set(seedKeys);
    for (const g of org.groups) {
      g.pair_keys = g.pair_keys.filter((k) => !keySet.has(k));
    }
    org.dismissed_pairs = org.dismissed_pairs.filter((k) => !keySet.has(k));

    org.groups.push({
      id,
      name: name || `Custom group ${idIndex}`,
      color,
      custom: true,
      pair_keys: [...seedKeys],
      settings,
    });
    org.groups = org.groups.filter((g) => g.pair_keys.length || g.custom || g.settings);

    const nextConnections = applySettingsToPairKeys(seedKeys, settings.behavior, settings);

    activeGroupId = id;
    selectedPairKeys.clear();
    ui.expanded.add(id);
    applyMutation(nextConnections, org);
  }

  function renameGroup(groupId, nextName) {
    const trimmed = nextName.trim();
    renamingGroupId = null;
    if (!trimmed) {
      render();
      return;
    }
    const org = cloneOrganization();
    const group = org.groups.find((g) => g.id === groupId);
    if (!group || group.name === trimmed) {
      render();
      return;
    }
    group.name = trimmed.slice(0, 160);
    group.custom = true;
    applyMutation(currentConnections(), org);
  }

  function recolorGroup(groupId, color) {
    if (!/^#[0-9a-fA-F]{6}$/.test(color)) return;
    const org = cloneOrganization();
    const group = org.groups.find((g) => g.id === groupId);
    if (!group || group.color === color) return;
    group.color = color;
    applyMutation(currentConnections(), org);
  }

  function swapPairFaces(key) {
    const entry = findPairEntry(key);
    if (!entry) return;
    if (entry.swapCheck && !entry.swapCheck.allowed) {
      callbacks.toast?.(roleConflictText(entry.swapCheck) || 'Cannot swap which surface is listed first on this pair.', 'error');
      return;
    }
    const nextConnections = currentConnections().map((pair) => {
      if (pairKey(pair) !== key) return pair;
      return {
        ...pair,
        primaryFaceRef: pair.secondaryFaceRef,
        secondaryFaceRef: pair.primaryFaceRef,
      };
    });
    applyMutation(nextConnections, cloneOrganization());
  }

  function splitActiveGroupByRole() {
    if (!currentModel || !currentProjection || !activeGroupId) return;
    const group = currentProjection.groups.find((entry) => entry.id === activeGroupId);
    if (!connectionGroupSettings(group)) {
      callbacks.toast?.('Define the group settings before splitting by face role.', 'error');
      return;
    }
    const result = splitGroupByFaceRole(currentModel, currentProjection, activeGroupId);
    if (!result) {
      callbacks.toast?.('All pairs in this group already share one geometric face role.');
      return;
    }
    activeGroupId = result.createdGroupIds[0];
    selectedPairKeys.clear();
    applyMutation(currentConnections(), result.organization);
    callbacks.toast?.(`Split into ${formatCount(result.createdGroupIds.length)} face-role groups.`);
  }

  function resetToAutoDetectedGroups() {
    if (!currentModel || !currentPhysical) return;
    const groups = buildPartPairGroups(currentModel, currentPhysical);
    const nextOrg = { groups, dismissed_pairs: [] };
    confirmResetPending = false;
    activeGroupId = groups[0]?.id ?? null;
    selectedPairKeys.clear();
    ui.expanded.clear();
    ui.solo = null;
    applyMutation(currentConnections(), nextOrg);
    callbacks.toast?.('Reset connection groups to auto-detected part pairs.');
  }

  function addManualPair(faceAId, faceBId) {
    if (!currentModel || !currentProjection) return false;
    const a = currentProjection.facesById.get(faceAId);
    const b = currentProjection.facesById.get(faceBId);
    if (!a || !b || !['Plane', 'Cylinder'].includes(a.type) || a.type !== b.type || a.instance_id === b.instance_id) {
      callbacks.toast?.('Choose two planar or cylindrical faces of the same type on different bodies.', 'error');
      return false;
    }
    const primaryFaceRef = { instance_id: a.instance_id, face_id: a.id };
    const secondaryFaceRef = { instance_id: b.instance_id, face_id: b.id };
    const key = pairKey({ primaryFaceRef, secondaryFaceRef });
    if (currentConnections().some((pair) => pairKey(pair) === key)) {
      callbacks.toast?.('That face pair already has a connection.', 'error');
      return false;
    }
    const cylindrical = a.type === 'Cylinder';
    let pair = asConnectionPair(
      { primaryFaceRef, secondaryFaceRef },
      cylindrical ? 'contact' : 'bonded',
    );
    const org = cloneOrganization();
    org.dismissed_pairs = org.dismissed_pairs.filter((k) => k !== key);
    const label = [a, b].map(({ instance_id: id }) =>
      currentProjection.partByInstance.get(id) ?? `Body ${id}`,
    ).sort().join(' ↔ ') + (cylindrical ? ' · cylindrical' : '');
    const destination = currentProjection.pairToGroup.get(key) ??
      currentProjection.groups.find((group) => !group.custom && group.name === label);
    const settings = connectionGroupSettings(destination);
    if (destination && !settings) {
      callbacks.toast?.(`Define settings for ${destination.name} before adding a manual pair to it.`, 'error');
      return false;
    }
    if (settings) {
      const issue = connectionGroupSettingsIssue(settings, [{ cylindrical }]);
      if (issue) {
        callbacks.toast?.(issue, 'error');
        return false;
      }
      pair = asConnectionPair(pair, settings.behavior, settings);
      org.groups.find((group) => group.id === destination.id).settings = settings;
    }
    const nextConnections = [...currentConnections(), pair];
    manualPrimaryRef = null;
    selectedPairKeys = new Set([key]);
    applyMutation(nextConnections, org);
    callbacks.toast?.(`Added manual connection Face ${a.id} ↔ Face ${b.id}.`);
    return true;
  }

  // --- Viewport Two-Way Pick & Hover API --------------------------------
  function handleViewportHover(faceId) {
    if (!open || !currentProjection) return null;
    const prevHoverPair = hoveredPairKey;
    const entries = faceId != null ? (currentProjection.faceToPairs.get(faceId) ?? []) : [];
    const entry = entries[0] ?? null;
    hoveredPairKey = entry?.key ?? null;
    if (hoveredPairKey !== prevHoverPair) {
      syncOverlay();
      updateRowHoverClasses();
    }
    if (!entry) return null;
    const group = currentProjection.pairToGroup.get(entry.key);
    if (!group) return { groupName: 'Dismissed', status: 'Dismissed', count: entries.length };
    return {
      groupName: group.name,
      status: entry.behavior === 'contact' ? 'Contact' : entry.behavior === 'bonded' ? 'Bonded' : 'Unreviewed',
      count: entries.length,
    };
  }

  function updateRowHoverClasses() {
    for (const node of root.querySelectorAll('.conn-row[data-pair-key]')) {
      node.classList.toggle('is-hovered', node.dataset.pairKey === hoveredPairKey);
    }
  }

  function openFastenerEditorForEntry(entry, group = null) {
    if (!entry || !currentProjection) return;
    if (entry.cylindrical) {
      callbacks.toast?.('Mount fasteners across a planar mating interface.', 'error');
      return;
    }
    const preferredFriction = group?.recommendedPresetId
      ? frictionPresetById(group.recommendedPresetId)
      : null;
    fastenerEditor = createBatchEditorState(entry, currentProjection.facesById, preferredFriction);
    manualPickMode = false;
    manualPrimaryRef = null;
    editorDismissed = false;
    renderEditor();
    syncOverlay();
    if (
      fastenerEditor.receiver_bore_faces.length ||
      fastenerEditor.clearance_bore_faces.length ||
      fastenerEditor.head_seat_faces.length
    ) {
      requestFastenerPreview();
    }
  }

  async function requestFastenerPreview() {
    if (!fastenerEditor || typeof callbacks.previewFasteners !== 'function') return;
    const ed = fastenerEditor;
    const hasAny =
      ed.receiver_bore_faces.length ||
      ed.clearance_bore_faces.length ||
      (ed.receiverRole === 'threaded_hole' && ed.head_seat_faces.length);
    if (!hasAny) {
      ed.preview = null;
      ed.previewError = '';
      ed.loading = false;
      renderEditor();
      return;
    }
    const token = ++fastenerPreviewToken;
    ed.loading = true;
    ed.preview = null;
    ed.previewError = '';
    renderEditor();
    try {
      const result = await callbacks.previewFasteners({
        primaryFaceRef: ed.primaryFaceRef,
        secondaryFaceRef: ed.secondaryFaceRef,
        receiver_instance_id: ed.receiverInstanceId,
        receiver_bore_faces: ed.receiver_bore_faces,
        clearance_bore_faces: ed.clearance_bore_faces,
        head_seat_faces: ed.receiverRole === 'threaded_hole' ? ed.head_seat_faces : [],
        receiver_role: ed.receiverRole,
        family: ed.family,
        nominal_size: ed.nominalSize || null,
        shank_mm: ed.shankMm ?? null,
        head_mm: ed.receiverRole === 'threaded_hole' ? (ed.headMm ?? null) : null,
        angle_deg: ed.receiverRole === 'threaded_hole' ? (ed.angleDeg ?? null) : null,
        seating_offset_mm: ed.receiverRole === 'threaded_hole' ? (ed.seatingOffsetMm ?? null) : null,
        preload_n: ed.receiverRole === 'pin_slot' ? 0 : Number(ed.preloadN ?? 0),
        preload_basis: ed.preloadBasis || DEFAULT_PRELOAD_BASIS,
        existing_connections: currentConnections(),
        id_prefix: allocateBatchPrefix(ed, currentConnections()),
      });
      if (token !== fastenerPreviewToken || !fastenerEditor) return;
      fastenerEditor.preview = result;
      fastenerEditor.previewError = '';
      fastenerEditor.loading = false;
      renderEditor();
    } catch (error) {
      if (token !== fastenerPreviewToken || !fastenerEditor) return;
      fastenerEditor.preview = null;
      fastenerEditor.previewError = error?.message || 'Could not preview fasteners.';
      fastenerEditor.loading = false;
      renderEditor();
    }
  }

  function applyFastenerEditorBatch() {
    if (!fastenerEditor || fastenerEditor.loading || !fastenerEditor.preview?.ready) return;
    const ed = fastenerEditor;
    const records = buildFastenerRecordsFromPreview(ed, ed.preview, currentConnections());
    const nextConnections = applyFastenersToConnections(currentConnections(), ed, records);
    const org = cloneOrganization();
    org.dismissed_pairs = org.dismissed_pairs.filter((k) => k !== ed.pairKey);
    const ownerGroup = currentProjection?.pairToGroup?.get(ed.pairKey);
    if (ownerGroup) {
      const orgGroup = org.groups.find((g) => g.id === ownerGroup.id);
      if (orgGroup && ownerGroup.pairs.length === 1) {
        orgGroup.settings = {
          behavior: 'contact',
          parameters: {
            fit: structuredClone(ed.fit ?? { mode: 'as_modeled' }),
            friction: structuredClone(ed.friction ?? { mode: 'frictionless' }),
          },
        };
      }
    }
    const summaryText = summarizeFasteners(records);
    fastenerEditor = null;
    fastenerPreviewToken += 1;
    applyMutation(nextConnections, org);
    callbacks.toast?.(`Applied ${summaryText} across the contact interface.`);
  }

  function removeFastenersFromEditor() {
    if (!fastenerEditor) return;
    const ed = fastenerEditor;
    const nextConnections = applyFastenersToConnections(currentConnections(), ed, []);
    fastenerEditor = null;
    fastenerPreviewToken += 1;
    applyMutation(nextConnections, cloneOrganization());
    callbacks.toast?.('Removed fasteners from this contact interface.');
  }

  // --- Fastener editor quick body visibility (eye toggles) ---------------
  // Presentation-only state on the editor record (`hiddenBodies`), never
  // persisted to physical connections or solver input.
  function ensureFastenerBodyVisible(instanceId) {
    const ed = fastenerEditor;
    if (!ed || instanceId == null) return;
    const at = ed.hiddenBodies.indexOf(instanceId);
    if (at >= 0) ed.hiddenBodies.splice(at, 1);
  }

  function toggleFastenerBodyHidden(instanceId) {
    const ed = fastenerEditor;
    if (!ed || instanceId == null) return;
    const at = ed.hiddenBodies.indexOf(instanceId);
    if (at >= 0) ed.hiddenBodies.splice(at, 1);
    else ed.hiddenBodies.push(instanceId);
    renderEditor();
    syncOverlay();
  }

  function handleFastenerViewportPick(faceId, { shiftKey = false } = {}) {
    if (!fastenerEditor || !currentProjection) return;
    const ed = fastenerEditor;
    const face = currentProjection.facesById.get(faceId);
    if (!face) return;

    const recName = currentProjection.instanceById.get(ed.receiverInstanceId)?.name ?? `Body ${ed.receiverInstanceId}`;
    const thruName = currentProjection.instanceById.get(ed.throughInstanceId)?.name ?? `Body ${ed.throughInstanceId}`;
    const clickedBodyName = currentProjection.instanceById.get(face.instance_id)?.name ?? `Body ${face.instance_id}`;

    if (faceId === ed.primaryFaceRef.face_id || faceId === ed.secondaryFaceRef.face_id) {
      callbacks.toast?.(
        `Face ${faceId} is this connection's mating plane. Click a bore hole or head seat instead.`,
      );
      return;
    }

    // Smart auto-routing by clicked body + face type so users do not have to
    // micromanage bucket switching between clearance bores and head seats.
    let targetBucket = null;
    if (face.instance_id === ed.receiverInstanceId) {
      if (face.type !== 'Cylinder') {
        callbacks.toast?.(
          `Face ${faceId} on ${recName} is ${face.type}. Click a cylindrical receiver hole on ${recName}.`,
          'error',
        );
        return;
      }
      targetBucket = 'receiver_bore_faces';
    } else if (face.instance_id === ed.throughInstanceId) {
      if (face.type === 'Cylinder') {
        targetBucket = 'clearance_bore_faces';
      } else if ((face.type === 'Plane' || face.type === 'Cone') && ed.receiverRole === 'threaded_hole') {
        targetBucket = 'head_seat_faces';
      } else {
        callbacks.toast?.(
          ed.receiverRole === 'pin_slot'
            ? `Pin slots use cylindrical clearance bores on ${thruName} (no head seat).`
            : `Face ${faceId} on ${thruName} is ${face.type}. Click a clearance bore or head seat.`,
          'error',
        );
        return;
      }
    } else {
      callbacks.toast?.(
        `Face ${faceId} belongs to ${clickedBodyName} (currently mounting ${recName} ↔ ${thruName}).`,
        'error',
      );
      return;
    }

    ed.activeBucket = targetBucket;
    // Guard against stale hidden state: a picked face belongs to a visible
    // body, so make sure that body is not still eye-toggled hidden.
    ensureFastenerBodyVisible(face.instance_id);
    // One-click full split bore selection (Shift+click toggles a single half-face).
    const groupFaces =
      !shiftKey && face.type === 'Cylinder'
        ? connectedCylinderFaces(currentModel, faceId)
        : [faceId];
    ed[targetBucket] = toggleFaceGroupInBucket(ed[targetBucket], groupFaces);
    syncOverlay();
    requestFastenerPreview();
  }

  function handleViewportPick(faceId, { button = 0, ctrlKey = false, shiftKey = false, position = null } = {}) {
    if (!open || !currentModel || !currentProjection) return;
    diagnosticPrimaryFaces = null;

    if (fastenerEditor && button === 0) {
      handleFastenerViewportPick(faceId, { shiftKey });
      return;
    }

    // Right-click OR armed [+ Manual pair] (left/right click only) creates a manual two-face pair.
    if (button === 2 || (manualPickMode && (button === 0 || button === 2))) {
      const face = currentProjection.facesById.get(faceId);
      if (!['Plane', 'Cylinder'].includes(face?.type)) {
        callbacks.toast?.('Choose a planar or cylindrical connection face.', 'error');
        return;
      }
      const ref = { face_id: faceId, instance_id: face.instance_id };
      if (!manualPrimaryRef || manualPrimaryRef.instance_id === ref.instance_id) {
        manualPrimaryRef = ref;
        syncOverlay();
        render();
        callbacks.toast?.(`Reference Face ${faceId} picked. Left-click the mating face on another body.`);
        return;
      }
      addManualPair(manualPrimaryRef.face_id, ref.face_id);
      return;
    }

    if (button !== 0) return;

    const hitEntry = nearestPairForFaceHit(currentProjection, faceId, position);
    if (!hitEntry) {
      callbacks.toast?.(`Face ${faceId} has no detected connection. Right-click or use "+ Manual pair" to pair it.`);
      return;
    }

    const owner = currentProjection.pairToGroup.get(hitEntry.key);
    if (ctrlKey && shiftKey) {
      const matches = sameAreaPairsInGroup(currentProjection, hitEntry);
      const keys = matches.map((item) => item.key);
      selectedPairKeys = new Set(keys);
      if (owner) {
        activeGroupId = owner.id;
        ui.expanded.add(owner.id);
      }
      callbacks.toast?.(
        `Selected ${formatCount(keys.length)} ${keys.length === 1 ? 'connection' : 'connections'} with the same mating area in ${owner?.name ?? 'this group'}.`,
      );
    } else if (shiftKey) {
      // Symmetry-matched face-role slice across repeated parts!
      const matches = matchingRolePairs(currentModel, currentProjection.parts, allEntries(), hitEntry);
      const keys = matches.length ? matches.map((item) => item.key) : [hitEntry.key];
      selectedPairKeys = new Set(keys);
      if (owner) {
        activeGroupId = owner.id;
        ui.expanded.add(owner.id);
      }
      callbacks.toast?.(`Selected ${formatCount(keys.length)} matching face-role ${keys.length === 1 ? 'connection' : 'connections'}.`);
    } else if (ctrlKey) {
      if (selectedPairKeys.has(hitEntry.key)) selectedPairKeys.delete(hitEntry.key);
      else selectedPairKeys.add(hitEntry.key);
      if (owner) {
        activeGroupId = owner.id;
        ui.expanded.add(owner.id);
      }
    } else {
      selectedPairKeys = new Set([hitEntry.key]);
      if (owner) {
        activeGroupId = owner.id;
        ui.expanded.add(owner.id);
      } else {
        activeGroupId = 'dismissed';
      }
    }
    render();
    syncOverlay();
    // Scroll selected row into view gently if present
    const targetRow = root.querySelector(`.conn-row[data-pair-key="${CSS.escape(hitEntry.key)}"]`);
    targetRow?.scrollIntoView({ block: 'nearest' });
  }

  // --- Rendering --------------------------------------------------------
  function renderFilterBar(proj) {
    const pills = [
      ['all', `All · ${proj.summary.total}`],
      ['unreviewed', `Unreviewed · ${proj.summary.unreviewed}`],
      ['contact', `Contact · ${proj.summary.contact}`],
      ['bonded', `Bonded · ${proj.summary.bonded}`],
      ...(proj.summary.conflicts ? [['conflicts', `${proj.summary.conflicts}`, 'triangle-exclamation-point']] : []),
      ...(proj.summary.dismissed ? [['dismissed', `Dismissed · ${proj.summary.dismissed}`]] : []),
    ];
    const bar = el('div', { class: 'conn-filter-bar', role: 'group', 'aria-label': 'Filter connections' },
      pills.map(([id, text, iconName]) => el('button', {
        type: 'button',
        class: `conn-filter-pill${filter === id ? ' active' : ''}${id === 'conflicts' ? ' warn' : ''}`,
        'aria-pressed': String(filter === id),
        onclick: () => {
          filter = id;
          render();
          syncOverlay();
        },
      }, [iconName ? icon(iconName, { size: 12 }) : null, text])),
    );
    if (proj.summary.configured > 0 && typeof callbacks.imprintConnections === 'function') {
      const imprintBtn = el('button', {
        type: 'button',
        class: 'conn-filter-pill',
        title: 'Split larger mating CAD faces to match their contact patches in a new STEP revision',
        onclick: async () => {
          imprintBtn.disabled = true;
          try {
            await callbacks.imprintConnections();
          } finally {
            imprintBtn.disabled = false;
          }
        },
      }, [icon('grid-3x3', { size: 11 }), 'Imprint patches']);
      bar.append(imprintBtn);
    }
    const search = el('input', {
      type: 'search',
      class: 'form-control conn-search',
      placeholder: 'Filter by part, group, or face ID…',
      'aria-label': 'Filter connections by part, group, or face ID',
      value: query,
    });
    search.addEventListener('input', () => {
      query = search.value;
      renderTreeAndInspector();
      syncOverlay();
    });
    return el('div', { class: 'conn-toolbar' }, [bar, search]);
  }

  function renderHeader(proj) {
    const overflowBtn = el('button', {
      type: 'button',
      class: 'tool-btn conn-icon-btn',
      title: 'Connection organization menu',
      'aria-label': 'Connection organization menu',
      'aria-expanded': 'false',
      popovertarget: 'connOverflowMenu',
    }, [icon('ellipsis-vertical', { size: 15 })]);
    const collapseBtn = el('button', {
      type: 'button',
      class: 'tool-btn conn-icon-btn',
      title: collapsed ? 'Expand Connections window' : 'Collapse Connections window',
      'aria-label': collapsed ? 'Expand Connections window' : 'Collapse Connections window',
      onclick: () => {
        collapsed = !collapsed;
        root.classList.toggle('collapsed', collapsed);
        render();
      },
    }, [icon(collapsed ? 'panel-right-open' : 'panel-right-close', { size: 15 })]);
    const head = el('div', { class: 'conn-win-head' }, [
      el('div', { class: 'conn-win-title-wrap' }, [
        el('div', { class: 'conn-win-title', text: 'Connections' }),
        el('div', {
          class: 'conn-win-subtitle',
          text: `${formatCount(proj.groups.length)} groups · ${formatCount(proj.summary.total)} pairs`,
        }),
      ]),
      el('div', { class: 'conn-win-head-actions' }, [
        ui.solo
          ? el('button', {
              type: 'button',
              class: 'tool-btn conn-solo-badge',
              title: 'Exit solo isolation',
              onclick: () => {
                ui.solo = null;
                render();
                syncOverlay();
              },
            }, ['Solo', icon('x', { size: 12 })])
          : el('button', {
              type: 'button',
              class: `tool-btn conn-foot-btn${ui.peek ? ' active' : ''}`,
              'aria-pressed': String(ui.peek),
              title: 'Ghost enclosing bracket walls so buried pocket faces are visible and directly clickable',
              text: 'Peek',
              onclick: () => {
                ui.peek = !ui.peek;
                render();
                syncOverlay();
              },
            }),
        el('button', {
          type: 'button',
          class: 'help-q',
          'data-glossary': 'bonded-connection',
          'aria-label': 'Explain connections in the glossary',
          title: 'Explain connections in the glossary',
        }, [icon('circle-question-mark', { size: 13 })]),
        overflowBtn,
        collapseBtn,
      ]),
    ]);

    const menu = el('div', {
      id: 'connOverflowMenu',
      class: 'conn-overflow-menu',
      role: 'menu',
      popover: 'auto',
    });
    function renderMenuItems() {
      menu.replaceChildren(
        !confirmResetPending
          ? el('button', {
              type: 'button',
              class: 'conn-menu-item',
              role: 'menuitem',
              text: 'Reset to auto-detected groups…',
              onclick: () => {
                confirmResetPending = true;
                renderMenuItems();
                menu.querySelector('.conn-menu-confirm button')?.focus?.();
              },
            })
          : el('div', { class: 'conn-menu-confirm' }, [
              el('p', {
                class: 'hint',
                text: 'Rebuild groups from auto-detected part pairs? Saved behaviors stay intact, but custom groups and renames will be replaced.',
              }),
              el('div', { class: 'setup-task-actions' }, [
                el('button', {
                  type: 'button',
                  class: 'tool-btn setup-confirm',
                  text: 'Confirm reset',
                  onclick: () => {
                    if (menu.matches(':popover-open')) menu.hidePopover();
                    resetToAutoDetectedGroups();
                  },
                }),
                el('button', {
                  type: 'button',
                  class: 'tool-btn',
                  text: 'Cancel',
                  onclick: () => {
                    confirmResetPending = false;
                    renderMenuItems();
                    menu.querySelector('.conn-menu-item')?.focus?.();
                  },
                }),
              ]),
            ]),
        el('button', {
          type: 'button',
          class: 'conn-menu-item',
          role: 'menuitem',
          onclick: () => {
            if (menu.matches(':popover-open')) menu.hidePopover();
            ui.neutralClay = !ui.neutralClay;
            callbacks.onAppearanceChange?.();
            render();
          },
        }, [
          ui.neutralClay ? icon('check', { size: 13 }) : null,
          ui.neutralClay ? 'Neutral clay shading (clear group colors)' : 'Use neutral clay shading',
        ]),
        el('button', {
          type: 'button',
          class: 'conn-menu-item',
          role: 'menuitem',
          text: 'Show all groups overview',
          onclick: () => {
            if (menu.matches(':popover-open')) menu.hidePopover();
            ui.hidden.clear();
            hiddenPairKeys.clear();
            ui.solo = null;
            activeGroupId = null;
            selectedPairKeys.clear();
            render();
            syncOverlay();
          },
        }),
        el('button', {
          type: 'button',
          class: 'conn-menu-item',
          role: 'menuitem',
          text: 'Collapse all groups',
          onclick: () => {
            if (menu.matches(':popover-open')) menu.hidePopover();
            ui.expanded.clear();
            render();
          },
        }),
      );
    }
    renderMenuItems();
    menu.style.display = 'none';
    menu.addEventListener('beforetoggle', (event) => {
      const isOpen = event.newState === 'open';
      overflowBtn.setAttribute('aria-expanded', String(isOpen));
      if (isOpen) positionOverflowMenu(menu, overflowBtn);
      else confirmResetPending = false;
    });
    menu.addEventListener('toggle', (event) => {
      if (event.newState === 'closed') {
        menu.style.display = 'none';
        renderMenuItems();
      }
    });
    ui.overflowBtn = overflowBtn;
    ui.overflowMenu = menu;
    return el('div', { class: 'conn-win-head-wrap' }, [head, menu]);
  }

  function renderTree(proj) {
    const tree = el('div', { class: 'conn-tree', role: 'tree', 'aria-label': 'Connection groups' });
    const visibleGroups = proj.groups.filter((g) => groupMatchesFilter(g));

    for (const group of visibleGroups) {
      const isExpanded = ui.expanded.has(group.id);
      const isSelectedGroup = activeGroupId === group.id && selectedPairKeys.size === 0;
      const hasSelectedChild = group.pairs.some((p) => selectedPairKeys.has(p.key));
      const isSolo = ui.solo?.kind === 'group' && ui.solo.id === group.id;
      const isVisible = ui.solo ? isSolo : !ui.hidden.has(group.id);
      const hasWarning = group.sharedFaceIds.length > 0 || group.adjacentMixedCount > 0 || group.roleConflictCount > 0;

      const eyeBtn = el('button', {
        type: 'button',
        class: `conn-eye-btn${isVisible ? ' on' : ''}${isSolo ? ' solo' : ''}`,
        title: isSolo
          ? 'Solo active · Alt + click to exit solo'
          : 'Click: toggle overlay visibility · Alt + click: solo & ghost shell',
        'aria-label': `Toggle ${group.name} visibility`,
        onclick: (event) => {
          event.stopPropagation();
          if (event.altKey) {
            ui.solo = isSolo ? null : { kind: 'group', id: group.id };
          } else {
            if (ui.solo) ui.solo = null;
            if (ui.hidden.has(group.id)) ui.hidden.delete(group.id);
            else ui.hidden.add(group.id);
          }
          render();
          syncOverlay();
        },
      }, [icon(isVisible ? 'eye' : 'eye-off', { size: 14 })]);

      const twisty = el('button', {
        type: 'button',
        class: 'conn-twisty',
        'aria-label': isExpanded ? `Collapse ${group.name}` : `Expand ${group.name}`,
        onclick: (event) => {
          event.stopPropagation();
          if (isExpanded) ui.expanded.delete(group.id);
          else ui.expanded.add(group.id);
          renderTreeAndInspector();
        },
      }, [icon(isExpanded ? 'chevron-down' : 'chevron-right', { size: 13 })]);

      const rail = el('span', { class: 'conn-color-rail' });

      let nameNode;
      if (renamingGroupId === group.id) {
        let cancelled = false;
        const input = el('input', {
          type: 'text',
          class: 'conn-rename-input',
          value: group.name,
          'aria-label': 'Rename group',
        });
        input.addEventListener('keydown', (event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            renameGroup(group.id, input.value);
          }
          if (event.key === 'Escape') {
            event.preventDefault();
            cancelled = true;
            renamingGroupId = null;
            renderTreeAndInspector();
            tree.querySelector(`[data-group-id="${group.id}"]`)?.focus?.();
          }
        });
        input.addEventListener('blur', () => {
          if (cancelled || renamingGroupId !== group.id) return;
          renameGroup(group.id, input.value);
        });
        queueMicrotask(() => {
          input.focus();
          input.select();
        });
        nameNode = input;
      } else {
        nameNode = el('span', { class: 'conn-group-name', title: `${group.name} (double-click to rename)` }, [
          group.name,
          ...(group.custom ? [' ', icon('star', { size: 11, class: 'conn-custom-star', title: 'Custom group' })] : []),
        ]);
        nameNode.addEventListener('dblclick', (event) => {
          event.stopPropagation();
          renamingGroupId = group.id;
          renderTreeAndInspector();
        });
      }

      const summaryNode = el('span', {
        class: `conn-row-meta${group.behavior === 'unreviewed' ? ' is-unreviewed' : ''}`,
        text: formatGroupSummary(group),
      });

      const warnNode = hasWarning
        ? el('span', {
            class: 'conn-warn-badge',
            title: group.roleConflictCount
              ? `${formatCount(group.roleConflictCount)} ${group.roleConflictCount === 1 ? 'pair has' : 'pairs have'} conflicting reference/mating sides`
              : group.sharedFaceIds.length
                ? `${formatCount(group.sharedFaceIds.length)} shared reference face(s) carry both bond and contact`
                : `${formatCount(group.adjacentMixedCount)} pair(s) border opposite behavior on same body joint`,
          }, [icon('triangle-exclamation-point', { size: 13 })])
        : null;

      const targetBtn = el('button', {
        type: 'button',
        class: `conn-target-btn${isSelectedGroup ? ' selected' : hasSelectedChild ? ' partial' : ''}`,
        title: 'Target entire group in Inspector',
        'aria-label': `Select group ${group.name}`,
        onclick: (event) => {
          event.stopPropagation();
          diagnosticPrimaryFaces = null;
          activeGroupId = group.id;
          selectedPairKeys.clear();
          render();
          syncOverlay();
        },
      });
      const targetIndicator = el('span', { class: 'conn-target-dot' });
      targetBtn.append(targetIndicator);

      const groupRow = el('div', {
        class: `conn-row conn-group-row conn-group-row-stacked${isSelectedGroup ? ' is-selected' : ''}${hasSelectedChild ? ' has-selected-child' : ''}`,
        role: 'treeitem',
        tabindex: '0',
        'aria-expanded': String(isExpanded),
        'data-group-id': group.id,
      }, [
        eyeBtn,
        twisty,
        rail,
        el('div', { class: 'conn-row-main' }, [nameNode, summaryNode]),
        warnNode,
        targetBtn,
      ]);
      groupRow.style.setProperty('--row-color', group.color);

      groupRow.addEventListener('click', () => {
        diagnosticPrimaryFaces = null;
        if (activeGroupId === group.id && selectedPairKeys.size === 0) {
          activeGroupId = null;
        } else {
          activeGroupId = group.id;
          selectedPairKeys.clear();
        }
        render();
        syncOverlay();
      });
      groupRow.addEventListener('keydown', (event) => {
        if (event.target !== groupRow) return;
        if (event.key !== 'Enter' && event.key !== ' ') return;
        if (event.key === ' ') event.preventDefault();
        groupRow.click();
        [...root.querySelectorAll('.conn-row[role="treeitem"]')]
          .find((n) => n.dataset.groupId === group.id)
          ?.focus?.();
      });
      groupRow.addEventListener('mouseenter', () => {
        if (hoveredGroupId !== group.id) {
          hoveredGroupId = group.id;
          syncOverlay();
        }
      });
      groupRow.addEventListener('mouseleave', () => {
        if (hoveredGroupId === group.id) {
          hoveredGroupId = null;
          syncOverlay();
        }
      });

      // Drag target for moving pairs into this group (adopts group settings!).
      groupRow.addEventListener('dragover', (event) => {
        if (!dragPairKeys.length) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        groupRow.classList.add('is-drag-over');
      });
      groupRow.addEventListener('dragleave', () => groupRow.classList.remove('is-drag-over'));
      groupRow.addEventListener('drop', (event) => {
        event.preventDefault();
        groupRow.classList.remove('is-drag-over');
        const keys = [...dragPairKeys];
        dragPairKeys = [];
        if (keys.length) movePairsToGroup(keys, group.id);
      });

      tree.append(groupRow);

      if (isExpanded) {
        const filteredPairs = group.pairs.filter((entry) => pairMatchesSearch(entry, group));
        const limit = ui.rowLimit(group.id);
        const shown = filteredPairs.slice(0, limit);
        for (const entry of shown) {
          tree.append(renderPairRow(entry, group));
        }
        if (filteredPairs.length > limit) {
          tree.append(el('button', {
            type: 'button',
            class: 'conn-more-btn',
            text: `Show ${Math.min(DEFAULT_ROW_BATCH, filteredPairs.length - limit)} more (${filteredPairs.length - limit} remaining)…`,
            onclick: () => {
              ui.showMoreRows(group.id);
              renderTreeAndInspector();
            },
          }));
        }
      }
    }

    // Dismissed bucket row (always visible as drop target or when dismissed filter active)
    if (proj.dismissed.length || filter === 'dismissed' || filter === 'all') {
      const isDismissedExpanded = ui.expanded.has('dismissed') || filter === 'dismissed';
      const dismissedRow = el('div', {
        class: `conn-row conn-group-row conn-dismissed-row${activeGroupId === 'dismissed' ? ' is-selected' : ''}`,
        role: 'treeitem',
        tabindex: '0',
        'aria-expanded': String(isDismissedExpanded),
        'data-group-id': 'dismissed',
      }, [
        el('span', { class: 'conn-eye-spacer' }),
        el('button', {
          type: 'button',
          class: 'conn-twisty',
          'aria-label': isDismissedExpanded ? 'Collapse Dismissed' : 'Expand Dismissed',
          onclick: (event) => {
            event.stopPropagation();
            if (ui.expanded.has('dismissed')) ui.expanded.delete('dismissed');
            else ui.expanded.add('dismissed');
            renderTreeAndInspector();
          },
        }, [icon(isDismissedExpanded ? 'chevron-down' : 'chevron-right', { size: 13 })]),
        el('span', { class: 'conn-color-rail conn-rail-muted' }),
        el('div', { class: 'conn-row-main' }, [
          el('span', { class: 'conn-group-name', text: 'Dismissed' }),
          el('span', { class: 'conn-row-meta', text: `${formatCount(proj.dismissed.length)}` }),
        ]),
      ]);
      dismissedRow.addEventListener('click', () => {
        if (activeGroupId === 'dismissed') {
          activeGroupId = null;
        } else {
          activeGroupId = 'dismissed';
          selectedPairKeys.clear();
          if (proj.dismissed.length) ui.expanded.add('dismissed');
        }
        render();
        syncOverlay();
      });
      dismissedRow.addEventListener('keydown', (event) => {
        if (event.target !== dismissedRow) return;
        if (event.key !== 'Enter' && event.key !== ' ') return;
        if (event.key === ' ') event.preventDefault();
        dismissedRow.click();
        [...root.querySelectorAll('.conn-row[role="treeitem"]')]
          .find((n) => n.dataset.groupId === 'dismissed')
          ?.focus?.();
      });
      dismissedRow.addEventListener('dragover', (event) => {
        if (!dragPairKeys.length) return;
        event.preventDefault();
        dismissedRow.classList.add('is-drag-over');
      });
      dismissedRow.addEventListener('dragleave', () => dismissedRow.classList.remove('is-drag-over'));
      dismissedRow.addEventListener('drop', (event) => {
        event.preventDefault();
        dismissedRow.classList.remove('is-drag-over');
        const keys = [...dragPairKeys];
        dragPairKeys = [];
        if (keys.length) movePairsToGroup(keys, 'dismissed');
      });
      tree.append(dismissedRow);
      if (isDismissedExpanded) {
        const limit = ui.rowLimit('dismissed');
        const shown = proj.dismissed.filter((entry) => pairMatchesSearch(entry)).slice(0, limit);
        for (const entry of shown) {
          tree.append(renderPairRow(entry, { id: 'dismissed', color: '#64748b', name: 'Dismissed' }));
        }
      }
    }

    if (!tree.childElementCount) {
      tree.append(el('p', { class: 'hint conn-empty', text: 'No connections match the current filter.' }));
    }
    return tree;
  }

  function renderPairRow(entry, group) {
    const isSelected = selectedPairKeys.has(entry.key);
    const isSolo = ui.solo?.kind === 'pair' && ui.solo.key === entry.key;
    const isVisible = ui.solo ? isSolo : (!ui.hidden.has(group.id) && !hiddenPairKeys.has(entry.key));
    const areaText = formatArea(entry.footprintArea);

    const eyeBtn = el('button', {
      type: 'button',
      class: `conn-eye-btn${isVisible ? ' on' : ''}${isSolo ? ' solo' : ''}`,
      title: 'Click: toggle pair overlay · Alt + click: solo pair',
      'aria-label': `Toggle pair ${entry.key} visibility`,
      onclick: (event) => {
        event.stopPropagation();
        if (event.altKey) {
          ui.solo = isSolo ? null : { kind: 'pair', key: entry.key };
        } else {
          if (ui.solo) ui.solo = null;
          if (hiddenPairKeys.has(entry.key)) hiddenPairKeys.delete(entry.key);
          else hiddenPairKeys.add(entry.key);
        }
        render();
        syncOverlay();
      },
    }, [icon(isVisible ? 'eye' : 'eye-off', { size: 14 })]);

    const rail = el('span', { class: 'conn-color-rail conn-color-rail-child' });

    const targetBox = el('span', { class: `conn-target-square${isSelected ? ' selected' : ''}` });

    const row = el('div', {
      class: `conn-row conn-pair-row${isSelected ? ' is-selected' : ''}${hoveredPairKey === entry.key ? ' is-hovered' : ''}`,
      role: 'treeitem',
      tabindex: '0',
      draggable: 'true',
      title: 'Click: select · Ctrl/Cmd + click: toggle selection · Shift + click: matching face role · Ctrl/Cmd + Shift + click: same mating area in group',
      'data-pair-key': entry.key,
    }, [
      eyeBtn,
      rail,
      el('div', { class: 'conn-row-main' }, [
        el('span', { class: 'conn-pair-name', text: formatPairShortLabel(entry, currentProjection) }),
        el('span', { class: 'conn-row-meta', text: areaText }),
      ]),
      entry.hasSharedFace || entry.hasAdjacentMixed || entry.hasRoleConflict
        ? el('span', {
            class: 'conn-warn-badge',
            title: entry.roleConflict
              ? roleConflictText(entry.roleConflict)
              : 'Conflicting or adjacent mixed connection behavior',
          }, [
            icon('triangle-exclamation-point', { size: 13 }),
          ])
        : null,
      el('span', { class: 'conn-target-btn' }, [targetBox]),
    ]);
    row.style.setProperty('--row-color', group.color);

    row.addEventListener('click', (event) => {
      diagnosticPrimaryFaces = null;
      if ((event.ctrlKey || event.metaKey) && event.shiftKey) {
        const matches = sameAreaPairsInGroup(currentProjection, entry);
        selectedPairKeys = new Set(matches.map((item) => item.key));
      } else if (event.ctrlKey || event.metaKey) {
        if (selectedPairKeys.has(entry.key)) selectedPairKeys.delete(entry.key);
        else selectedPairKeys.add(entry.key);
      } else if (event.shiftKey) {
        const matches = matchingRolePairs(currentModel, currentProjection.parts, allEntries(), entry);
        selectedPairKeys = new Set(matches.length ? matches.map((m) => m.key) : [entry.key]);
      } else {
        selectedPairKeys = new Set([entry.key]);
      }
      activeGroupId = group.id;
      render();
      syncOverlay();
    });
    row.addEventListener('keydown', (event) => {
      if (event.target !== row) return;
      if (event.key !== 'Enter' && event.key !== ' ') return;
      if (event.key === ' ') event.preventDefault();
      row.click();
      [...root.querySelectorAll('.conn-row[role="treeitem"]')]
        .find((n) => n.dataset.pairKey === entry.key)
        ?.focus?.();
    });
    row.addEventListener('mouseenter', () => {
      if (hoveredPairKey !== entry.key) {
        hoveredPairKey = entry.key;
        syncOverlay();
      }
    });
    row.addEventListener('mouseleave', () => {
      if (hoveredPairKey === entry.key) {
        hoveredPairKey = null;
        syncOverlay();
      }
    });
    row.addEventListener('dragstart', (event) => {
      dragPairKeys = selectedPairKeys.has(entry.key) ? [...selectedPairKeys] : [entry.key];
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', dragPairKeys.join(','));
      row.classList.add('is-dragging');
    });
    row.addEventListener('dragend', () => {
      dragPairKeys = [];
      row.classList.remove('is-dragging');
    });
    return row;
  }

  function renderActionBar(proj) {
    const newGroupBtn = el('button', {
      type: 'button',
      class: 'tool-btn conn-foot-btn',
      title: 'Create a custom group (or drop dragged pairs here)',
      onclick: () => createCustomGroup([...selectedPairKeys]),
    }, [icon('plus', { size: 12 }), 'Group']);
    newGroupBtn.addEventListener('dragover', (event) => {
      if (!dragPairKeys.length) return;
      event.preventDefault();
      newGroupBtn.classList.add('is-drag-over');
    });
    newGroupBtn.addEventListener('dragleave', () => newGroupBtn.classList.remove('is-drag-over'));
    newGroupBtn.addEventListener('drop', (event) => {
      event.preventDefault();
      newGroupBtn.classList.remove('is-drag-over');
      const keys = [...dragPairKeys];
      dragPairKeys = [];
      if (keys.length) createCustomGroup(keys);
    });

    const activeGroup = proj.groups.find((g) => g.id === activeGroupId);
    const splitBtn = el('button', {
      type: 'button',
      class: 'tool-btn conn-foot-btn',
      title: 'Split active group into geometric face-role groups by mating area',
      text: 'Split by role',
      disabled: !activeGroup || activeGroup.pairs.length < 2 ? '' : null,
      onclick: splitActiveGroupByRole,
    });

    const manualBtn = el('button', {
      type: 'button',
      class: `tool-btn conn-foot-btn${manualPickMode ? ' active' : ''}`,
      'aria-pressed': String(manualPickMode),
      title: 'Left-click two faces on different bodies to add a manual connection pair',
      onclick: () => {
        manualPickMode = !manualPickMode;
        manualPrimaryRef = null;
        render();
        syncOverlay();
      },
    }, manualPickMode ? ['Picking pair…'] : [icon('plus', { size: 12 }), 'Manual pair']);

    const canDismiss = selectedPairKeys.size > 0 || (activeGroup && activeGroup.pairs.length > 0);
    const trashBtn = el('button', {
      type: 'button',
      class: 'tool-btn conn-foot-btn conn-icon-btn',
      title: selectedPairKeys.size
        ? `Dismiss ${formatCount(selectedPairKeys.size)} selected pair(s)`
        : 'Dismiss active group',
      'aria-label': 'Dismiss selected connections',
      disabled: canDismiss ? null : '',
      onclick: () => {
        if (selectedPairKeys.size) {
          movePairsToGroup([...selectedPairKeys], 'dismissed');
        } else if (activeGroup) {
          setGroupBehavior(activeGroup.id, 'dismissed');
        }
      },
    }, [icon('trash-2', { size: 13 })]);

    return el('div', { class: 'conn-action-bar' }, [
      newGroupBtn,
      splitBtn,
      manualBtn,
      trashBtn,
    ]);
  }

  function renderManualEntryPanel() {
    if (!manualPickMode) return null;
    const primaryInput = el('input', {
      type: 'number', min: 1, step: 1, class: 'form-control',
      placeholder: 'Reference ID', 'aria-label': 'Reference face ID',
      value: manualPrimaryRef?.face_id ?? '',
    });
    const secondaryInput = el('input', {
      type: 'number', min: 1, step: 1, class: 'form-control',
      placeholder: 'Mating ID', 'aria-label': 'Mating face ID',
    });
    const submitManualPair = () =>
      addManualPair(primaryInput.valueAsNumber, secondaryInput.valueAsNumber);
    const onEnter = (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        submitManualPair();
      }
    };
    primaryInput.addEventListener('keydown', onEnter);
    secondaryInput.addEventListener('keydown', onEnter);
    return el('div', { class: 'conn-manual-panel' }, [
      el('p', {
        class: 'hint',
        text: manualPrimaryRef
          ? `Reference Face ${manualPrimaryRef.face_id} selected. Left-click the mating face on another body in the 3D view.`
          : 'Left-click the reference face in the 3D view, then the mating face on another body (or enter IDs below).',
      }),
      el('details', { class: 'conn-manual-ids' }, [
        el('summary', { text: 'Add by CAD face ID' }),
        el('div', { class: 'two-col' }, [primaryInput, secondaryInput]),
        el('div', { class: 'setup-task-actions' }, [
          el('button', {
            type: 'button',
            class: 'tool-btn setup-confirm',
            text: 'Add pair',
            onclick: submitManualPair,
          }),
          el('button', {
            type: 'button',
            class: 'tool-btn',
            text: 'Done',
            onclick: () => {
              manualPickMode = false;
              manualPrimaryRef = null;
              render();
              syncOverlay();
            },
          }),
        ]),
      ]),
    ]);
  }

  function renderFastenerFooter(proj) {
    if (!fastenerEditor) return null;
    const ed = fastenerEditor;
    const recName = proj.instanceById.get(ed.receiverInstanceId)?.name ?? `Body ${ed.receiverInstanceId}`;
    const thruName = proj.instanceById.get(ed.throughInstanceId)?.name ?? `Body ${ed.throughInstanceId}`;
    const existingCount = connectionFasteners(
      currentConnections().find((c) => pairKey(c) === ed.pairKey),
    ).length;
    const readyCount = !ed.loading && ed.preview?.ready ? ed.preview.paired.length : 0;

    const allBucketsPicked =
      ed.receiver_bore_faces.length > 0 &&
      ed.clearance_bore_faces.length > 0 &&
      (ed.receiverRole !== 'threaded_hole' || ed.head_seat_faces.length > 0);
    const showPreviewIssue = allBucketsPicked && Boolean(ed.preview?.issues?.length);

    let statusText = '';
    if (ed.loading) {
      statusText = 'Measuring bores and pairing features…';
    } else if (ed.previewError) {
      statusText = ed.previewError;
    } else if (readyCount > 0) {
      statusText = `${formatCount(readyCount)} ${readyCount === 1 ? 'fastener' : 'fasteners'} paired. Pick more holes & seats to add them, or apply.`;
    } else if (showPreviewIssue) {
      statusText = ed.preview.issues[0];
    } else if (!ed.receiver_bore_faces.length) {
      statusText = `Next: pick holes on ${recName} (blue outline marks ${thruName}).`;
    } else if (!ed.clearance_bore_faces.length) {
      statusText = `Next: pick through-holes${ed.receiverRole === 'threaded_hole' ? ' & head seats' : ''} on ${thruName}.`;
    } else if (ed.receiverRole === 'threaded_hole' && !ed.head_seat_faces.length) {
      statusText = `Next: pick head seats on ${thruName}.`;
    }

    return el('div', { class: 'conn-fastener-footer' }, [
      statusText
        ? el('div', {
            class: `conn-fastener-status${ed.previewError || showPreviewIssue ? ' warn' : readyCount ? ' ready' : ''}`,
            text: statusText,
          })
        : null,
      el('div', { class: 'setup-task-actions conn-fastener-actions' }, [
        el('button', {
          type: 'button',
          class: 'tool-btn setup-confirm',
          disabled: readyCount ? null : '',
          text: readyCount
            ? `Apply ${formatCount(readyCount)} ${ed.receiverRole === 'pin_slot' ? (readyCount === 1 ? 'pin' : 'pins') : (readyCount === 1 ? 'fastener' : 'fasteners')}`
            : 'Apply fasteners',
          onclick: applyFastenerEditorBatch,
        }),
        existingCount
          ? el('button', {
              type: 'button',
              class: 'tool-btn',
              text: 'Remove all',
              onclick: removeFastenersFromEditor,
            })
          : null,
        el('button', {
          type: 'button',
          class: 'tool-btn',
          text: 'Cancel',
          onclick: () => {
            fastenerEditor = null;
            fastenerPreviewToken += 1;
            renderEditor();
            syncOverlay();
          },
        }),
      ]),
    ]);
  }

  function renderFastenerEditor(proj) {
    const ed = fastenerEditor;
    const inspector = el('div', { class: 'conn-inspector conn-fastener-editor' });
    const recName = proj.instanceById.get(ed.receiverInstanceId)?.name ?? `Body ${ed.receiverInstanceId}`;
    const thruName = proj.instanceById.get(ed.throughInstanceId)?.name ?? `Body ${ed.throughInstanceId}`;

    // Header: active interface + swap bodies
    inspector.append(
      el('div', { class: 'conn-insp-head' }, [
        el('span', { class: 'conn-insp-tag', text: `Mount · ${recName} ↔ ${thruName}` }),
        el('button', {
          type: 'button',
          class: 'text-button conn-breadcrumb',
          title: 'Swap which body holds the receiving holes vs clearance bores and head seats',
          onclick: () => {
            [ed.receiverInstanceId, ed.throughInstanceId] = [ed.throughInstanceId, ed.receiverInstanceId];
            ed.receiver_bore_faces = [];
            ed.clearance_bore_faces = [];
            ed.head_seat_faces = [];
            ed.viewFocus = 'receiver';
            ed.activeBucket = 'receiver_bore_faces';
            ed.hiddenBodies = []; // stale eye toggles would hide the wrong body after a swap
            ed.preview = null;
            ed.previewError = '';
            renderEditor();
            syncOverlay();
          },
        }, [icon('arrow-left-right', { size: 12 }), 'Swap']),
      ]),
    );

    // Bodies strip: each body chip shows its 3D tint dot, focuses that body
    // solid on click, and owns its own eye toggle so there is never any
    // ambiguity about which icon hides which part.
    const makeBodyChip = (focusId, bodyId, bodyName, tintColor) => {
      const isHidden = ed.hiddenBodies.includes(bodyId);
      const isFocused = ed.viewFocus === focusId && !isHidden;
      const dot = el('span', { class: 'conn-fastener-dot' });
      dot.style.background = tintColor;
      return el('div', { class: `conn-fastener-body-chip${isFocused ? ' active' : ''}${isHidden ? ' is-hidden' : ''}` }, [
        el('button', {
          type: 'button',
          class: 'conn-fastener-body-btn',
          'aria-pressed': String(isFocused),
          title: `Focus ${bodyName} solid (click again to show both bodies)`,
          onclick: () => {
            ensureFastenerBodyVisible(bodyId);
            if (ed.viewFocus === focusId) {
              ed.viewFocus = 'both';
              ensureFastenerBodyVisible(ed.receiverInstanceId);
              ensureFastenerBodyVisible(ed.throughInstanceId);
            } else {
              ed.viewFocus = focusId;
              if (focusId === 'receiver') ed.activeBucket = 'receiver_bore_faces';
              else if (ed.activeBucket === 'receiver_bore_faces') ed.activeBucket = 'clearance_bore_faces';
            }
            renderEditor();
            syncOverlay();
          },
        }, [dot, el('span', { class: 'conn-fastener-body-name', text: bodyName })]),
        el('button', {
          type: 'button',
          class: `conn-eye-btn${isHidden ? '' : ' on'}`,
          'aria-pressed': String(isHidden),
          'aria-label': isHidden ? `Show ${bodyName} in 3D` : `Hide ${bodyName} in 3D`,
          title: isHidden ? `Show ${bodyName} in 3D` : `Hide ${bodyName} to see buried holes`,
          onclick: (event) => {
            event.stopPropagation();
            toggleFastenerBodyHidden(bodyId);
          },
        }, [icon(isHidden ? 'eye-off' : 'eye', { size: 12 })]),
      ]);
    };

    const bothActive = ed.viewFocus === 'both' && !ed.hiddenBodies.length;
    inspector.append(
      el('div', { class: 'conn-fastener-bodies-row', role: 'group', 'aria-label': 'Bodies in this joint' }, [
        makeBodyChip('receiver', ed.receiverInstanceId, recName, '#f59e0b'),
        makeBodyChip('through', ed.throughInstanceId, thruName, '#38bdf8'),
        el('button', {
          type: 'button',
          class: `conn-fastener-both-btn${bothActive ? ' active' : ''}`,
          'aria-pressed': String(bothActive),
          title: 'Show both bodies solid (unrelated bodies stay ghosted)',
          text: 'Both',
          onclick: () => {
            ed.viewFocus = 'both';
            ensureFastenerBodyVisible(ed.receiverInstanceId);
            ensureFastenerBodyVisible(ed.throughInstanceId);
            renderEditor();
            syncOverlay();
          },
        }),
      ]),
    );

    // 1. Compact feature pick cards (clicking a card focuses that body in 3D;
    //    clicking any 3D cylinder/seat auto-routes to the right bucket & selects full split holes!)
    const buckets = [
      ['receiver_bore_faces', recName, 'receiver', ed.preview?.receiver_holes?.length ?? null, 'hole', 'holes'],
      ['clearance_bore_faces', thruName, 'through', ed.preview?.clearance_holes?.length ?? null, 'hole', 'holes'],
      ...(ed.receiverRole === 'threaded_hole'
        ? [['head_seat_faces', thruName, 'through', ed.preview?.head_seats?.length ?? null, 'seat', 'seats']]
        : []),
    ];
    const bucketWrap = el('div', { class: 'conn-fastener-buckets' });
    for (const [bucketKey, bodyLabel, targetFocus, groupedCount, singular, plural] of buckets) {
      const meta = FASTENER_BUCKET_META[bucketKey];
      const faceIds = ed[bucketKey];
      // Active highlight follows only the picked feature slot, never the 3D
      // visibility focus, so focusing a body does not light up unrelated cards.
      const isFocused = ed.activeBucket === bucketKey;
      const stepLabel = meta.stepLabel(ed.receiverRole);
      const stepText = stepLabel.replace(/^\d+\.\s*/, '');
      const countText = groupedCount != null
        ? `${formatCount(groupedCount)} ${groupedCount === 1 ? singular : plural}`
        : faceIds.length
          ? `${formatCount(faceIds.length)} ${faceIds.length === 1 ? 'face' : 'faces'}`
          : `0 ${plural}`;
      const dot = el('span', { class: 'conn-fastener-dot' });
      dot.style.background = meta.color;

      const card = el('div', {
        class: `conn-fastener-bucket conn-fastener-bucket-compact${isFocused ? ' active' : ''}${faceIds.length ? ' has-selection' : ''}`,
        role: 'button',
        tabindex: '0',
        title: `Click to pick ${stepText.toLowerCase()} on ${bodyLabel}`,
      }, [
        el('div', { class: 'conn-fastener-bucket-head' }, [
          el('span', { class: 'conn-fastener-bucket-pick' }, [dot, `${stepLabel} · ${bodyLabel}`]),
          el('div', { class: 'conn-fastener-bucket-right' }, [
            el('span', { class: 'conn-fastener-count-pill', text: countText }),
            faceIds.length
              ? el('button', {
                  type: 'button',
                  class: 'text-button',
                  text: 'Clear',
                  onclick: (event) => {
                    event.stopPropagation();
                    ed[bucketKey] = [];
                    syncOverlay();
                    requestFastenerPreview();
                  },
                })
              : null,
          ]),
        ]),
        isFocused ? el('p', { class: 'hint conn-fastener-pick-guide', text: `${meta.pickGuide(bodyLabel, ed.receiverRole)} (Shift+click for one half.)` }) : null,
      ]);
      const activateBucket = () => {
        ed.activeBucket = bucketKey;
        ed.viewFocus = targetFocus;
        // Never leave the user clicking thin air: activating a pick bucket
        // on a hidden body unhides it first.
        ensureFastenerBodyVisible(targetFocus === 'receiver' ? ed.receiverInstanceId : ed.throughInstanceId);
        renderEditor();
        syncOverlay();
      };
      card.addEventListener('click', activateBucket);
      card.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          activateBucket();
        }
      });
      bucketWrap.append(card);
    }

    const manualIdsDetails = el('details', { class: 'conn-manual-ids', open: ed.manualIdsOpen ? '' : null }, [
      el('summary', { text: 'Enter CAD face IDs manually' }),
      ...buckets.map(([bucketKey, bodyLabel]) => {
        const meta = FASTENER_BUCKET_META[bucketKey];
        const idInput = el('input', {
          type: 'text',
          class: 'form-control conn-fastener-id-input',
          placeholder: `Face IDs on ${bodyLabel}`,
          'aria-label': `${meta.label} face IDs`,
          value: ed[bucketKey].join(', '),
        });
        idInput.addEventListener('change', () => {
          ed[bucketKey] = parseFaceIdList(idInput.value);
          syncOverlay();
          requestFastenerPreview();
        });
        return el('label', { class: 'field-label' }, [`${meta.label} (${bodyLabel})`, idInput]);
      }),
    ]);
    manualIdsDetails.addEventListener('toggle', () => {
      ed.manualIdsOpen = manualIdsDetails.open;
    });

    inspector.append(
      bucketWrap,
      manualIdsDetails,
    );

    // 2. Dense matrix for role + hardware + preload
    const familySelect = el('select', { class: 'form-control setup-matrix-select', 'aria-label': 'Fastener family' }, [
      el('option', { value: 'metric', selected: ed.family === 'metric' ? '' : null, text: 'Metric' }),
      el('option', { value: 'inch', selected: ed.family === 'inch' ? '' : null, text: 'Inch' }),
    ]);
    familySelect.addEventListener('change', () => {
      ed.family = familySelect.value;
      ed.nominalSize = FASTENER_NOMINAL_SIZES[ed.family][0];
      requestFastenerPreview();
    });

    const sizes = FASTENER_NOMINAL_SIZES[ed.family] ?? FASTENER_NOMINAL_SIZES.metric;
    const nominalSelect = el('select', { class: 'form-control setup-matrix-select', 'aria-label': 'Nominal fastener size' },
      sizes.map((size) => el('option', {
        value: size,
        selected: ed.nominalSize === size ? '' : null,
        text: size,
      })),
    );
    nominalSelect.addEventListener('change', () => {
      ed.nominalSize = nominalSelect.value;
      requestFastenerPreview();
    });

    const preloadInput = el('input', {
      type: 'number',
      class: 'form-control setup-matrix-input',
      min: '0',
      step: 'any',
      'aria-label': 'Axial preload per bolt (N)',
      value: ed.preloadN ?? 100,
    });
    preloadInput.addEventListener('change', () => {
      const val = preloadInput.valueAsNumber;
      ed.preloadN = Number.isFinite(val) && val >= 0 ? val : 0;
      requestFastenerPreview();
    });

    const hwTable = el('table', { class: 'setup-prop-matrix conn-fastener-matrix' }, [
      el('tbody', {}, [
        el('tr', {}, [
          el('th', { scope: 'row', class: 'setup-matrix-label', text: 'Type' }),
          el('td', { class: 'setup-matrix-val' }, [
            el('div', { class: 'conn-behavior-seg conn-fastener-type-seg', role: 'group', 'aria-label': 'Receiving hole role' },
              (['threaded_hole', 'pin_slot']).map((roleId) => el('button', {
                type: 'button',
                class: `conn-seg-btn${ed.receiverRole === roleId ? ' active' : ''}`,
                'aria-pressed': String(ed.receiverRole === roleId),
                text: RECEIVER_ROLE_LABELS[roleId],
                onclick: () => {
                  if (ed.receiverRole === roleId) return;
                  ed.receiverRole = roleId;
                  if (roleId === 'pin_slot') {
                    ed.preloadN = 0;
                    if (ed.activeBucket === 'head_seat_faces') ed.activeBucket = 'clearance_bore_faces';
                  } else if (!(ed.preloadN > 0)) {
                    ed.preloadN = 100;
                  }
                  syncOverlay();
                  requestFastenerPreview();
                },
              })),
            ),
          ]),
        ]),
        el('tr', {}, [
          el('th', { scope: 'row', class: 'setup-matrix-label', text: 'Hardware' }),
          el('td', { class: 'setup-matrix-val' }, [
            el('div', { class: 'conn-fastener-hw-inline' }, [familySelect, nominalSelect]),
          ]),
        ]),
        ...(ed.receiverRole === 'threaded_hole'
          ? [el('tr', {}, [
              el('th', { scope: 'row', class: 'setup-matrix-label', text: 'Preload' }),
              el('td', { class: 'setup-matrix-val' }, [
                el('div', { class: 'conn-fastener-hw-inline' }, [
                  preloadInput,
                  el('span', { class: 'hint', text: 'N / bolt' }),
                ]),
              ]),
            ])]
          : []),
      ]),
    ]);
    inspector.append(hwTable);

    // Collapsible friction, preload basis & custom diameter overrides
    const frictionSummary = ed.friction?.mode === 'coulomb'
      ? `μ = ${formatNumber(ed.friction.mu)}`
      : 'μ = 0';
    const customShank = el('input', {
      type: 'number', class: 'form-control', min: '0.1', step: 'any', placeholder: 'Nominal',
      value: ed.shankMm ?? '',
    });
    customShank.addEventListener('change', () => {
      ed.shankMm = Number.isFinite(customShank.valueAsNumber) && customShank.valueAsNumber > 0
        ? customShank.valueAsNumber : null;
      requestFastenerPreview();
    });
    const customHead = el('input', {
      type: 'number', class: 'form-control', min: '0.1', step: 'any', placeholder: 'Nominal',
      value: ed.headMm ?? '',
    });
    customHead.addEventListener('change', () => {
      ed.headMm = Number.isFinite(customHead.valueAsNumber) && customHead.valueAsNumber > 0
        ? customHead.valueAsNumber : null;
      requestFastenerPreview();
    });
    const basisInput = el('input', {
      type: 'text',
      class: 'form-control',
      'aria-label': 'Preload assumption basis',
      value: ed.preloadBasis || DEFAULT_PRELOAD_BASIS,
    });
    basisInput.addEventListener('change', () => {
      ed.preloadBasis = basisInput.value.trim() || DEFAULT_PRELOAD_BASIS;
    });

    const ownerGroup = proj.pairToGroup.get(ed.pairKey);
    const advancedDetails = el('details', { class: 'conn-manual-ids', open: ed.advancedOpen ? '' : null }, [
      el('summary', { text: `Interface friction (${frictionSummary}) · Basis · Custom Ø` }),
      el('p', {
        class: 'hint',
        text: ed.receiverRole === 'threaded_hole'
          ? 'Heat-set insert pockets and directly tapped holes use the same effective engagement; measured bore Ø does not certify insert fit.'
          : 'Locates and bears laterally with free frictionless axial sliding (0 N clamping). Unresolved: radial clearance, unilateral bearing, axial friction, elongated slot-axis sliding.',
      }),
      frictionEditor(
        ed.friction,
        (value) => {
          ed.friction = value;
          renderEditor();
        },
        'Interface contact friction',
        [],
        ownerGroup?.recommendedPresetId ?? null,
      ),
      ...(ed.receiverRole === 'threaded_hole'
        ? [el('label', { class: 'field-label' }, ['Preload assumption basis', basisInput])]
        : []),
      el('div', { class: 'two-col' }, [
        el('label', { class: 'field-label' }, ['Custom shank Ø (mm)', customShank]),
        ...(ed.receiverRole === 'threaded_hole'
          ? [el('label', { class: 'field-label' }, ['Custom head Ø (mm)', customHead])]
          : []),
      ]),
    ]);
    advancedDetails.addEventListener('toggle', () => {
      ed.advancedOpen = advancedDetails.open;
    });
    inspector.append(advancedDetails);

    // 3. Live paired review rows & issues (only warn about unmatched features
    //    once all required pick steps have at least one selection).
    if (ed.preview) {
      const pv = ed.preview;
      const allBucketsPicked =
        ed.receiver_bore_faces.length > 0 &&
        ed.clearance_bore_faces.length > 0 &&
        (ed.receiverRole !== 'threaded_hole' || ed.head_seat_faces.length > 0);
      if (allBucketsPicked && pv.issues?.length) {
        inspector.append(el('div', { class: 'conn-warning-box' },
          pv.issues.map((msg) => el('p', { text: msg })),
        ));
      }
      if (allBucketsPicked && pv.paired?.length) {
        const list = el('div', { class: 'conn-fastener-review' });
        for (const item of pv.paired) {
          const r = item.resolved;
          const recText = `Ø${formatNumber(item.receiver_bore_diameter_mm)} (${formatFaceGroup(item.receiver_bore_faces)})`;
          const clrText = `Ø${formatNumber(item.clearance_bore_diameter_mm)} (${formatFaceGroup(item.clearance_bore_faces)})`;
          const seatText = item.head_seat_faces?.length
            ? ` · Seat ${formatFaceGroup(item.head_seat_faces)}`
            : '';
          const hwText = r
            ? `${r.nominal}`
            : ed.nominalSize || 'Custom';
          list.append(el('div', {
            class: `conn-fastener-row${item.issue ? ' has-issue' : ''}`,
          }, [
            el('div', { class: 'conn-fastener-row-title' }, [
              el('strong', { text: `${item.label} · ${hwText}` }),
              el('span', { class: 'conn-row-meta', text: item.issue ? 'Check' : 'Paired ✓' }),
            ]),
            el('div', {
              class: 'hint',
              text: `Rec ${recText} ← Clr ${clrText}${seatText}`,
            }),
            item.issue ? el('div', { class: 'hint error-text', text: item.issue }) : null,
          ]));
        }
        inspector.append(list);
      }
    }

    return inspector;
  }

  function renderInspector(proj) {
    if (fastenerEditor) return renderFastenerEditor(proj);
    const inspector = el('div', { class: 'conn-inspector' });
    const manual = renderManualEntryPanel();
    if (manual) inspector.append(manual);

    // Case 1: Individual pair or multi-selection targeted
    if (selectedPairKeys.size > 0) {
      const keys = [...selectedPairKeys];
      const entries = keys.map(findPairEntry).filter(Boolean);
      if (!entries.length) {
        inspector.append(el('p', { class: 'hint', text: 'Select a group or connection to inspect.' }));
        return inspector;
      }
      const first = entries[0];
      const owner = proj.pairToGroup.get(first.key);
      const allSameOwner = owner && entries.every((item) => proj.pairToGroup.get(item.key)?.id === owner.id);

      const header = el('div', { class: 'conn-insp-head' }, [
        el('span', {
          class: 'conn-insp-tag',
          text: entries.length === 1 ? 'Connection' : `${formatCount(entries.length)} connections selected`,
        }),
        allSameOwner
          ? el('button', {
              type: 'button',
              class: 'text-button conn-breadcrumb',
              onclick: () => {
                activeGroupId = owner.id;
                selectedPairKeys.clear();
                render();
                syncOverlay();
              },
            }, [owner.name, icon('arrow-up-right', { size: 12 })])
          : null,
      ]);
      inspector.append(header);

      if (entries.length === 1) {
        const { primaryFaceRef: a, secondaryFaceRef: b } = first.pair;
        const primaryBody = proj.instanceById?.get(a.instance_id)?.name ?? `Body ${a.instance_id}`;
        const secondaryBody = proj.instanceById?.get(b.instance_id)?.name ?? `Body ${b.instance_id}`;
        const swapBlocked = Boolean(first.saved && first.swapCheck && !first.swapCheck.allowed);
        const pairTolerance = first.saved && first.pair.behavior !== 'contact'
          ? Number(first.pair.parameters?.position_tolerance_mm)
          : null;
        inspector.append(
          el('div', { class: 'conn-insp-title', text: formatPairShortLabel(first, proj) }),
          el('details', { class: 'conn-manual-ids' }, [
            el('summary', { text: 'Contact side & tolerance' }),
            el('p', {
              class: 'hint',
              text: 'Which surface comes first matters: the reference surface anchors the joint, and the mating surface presses or bonds onto it. Only the reference side can be shared across several connections.',
            }),
            el('p', {
              class: 'hint',
              text: `Reference surface: ${primaryBody} · Face ${a.face_id} (${formatArea(first.primaryArea)})`,
            }),
            el('p', {
              class: 'hint',
              text: `Mating surface: ${secondaryBody} · Face ${b.face_id} (${formatArea(first.secondaryArea)})${first.behavior === 'contact' ? ' (saved contact force vectors act on this body).' : ''}`,
            }),
            Number.isFinite(pairTolerance)
              ? el('p', {
                  class: 'hint',
                  text: `Glue tolerance: ${formatNumber(pairTolerance)} mm (faces within this distance are pulled together and glued; set with the group).`,
                })
              : null,
            first.saved
              ? el('button', {
                  type: 'button',
                  class: 'tool-btn',
                  disabled: swapBlocked ? '' : null,
                  title: swapBlocked
                    ? roleConflictText(first.swapCheck)
                    : 'Swap which surface is listed first (reference ↔ mating)',
                  onclick: () => swapPairFaces(first.key),
                }, [icon('arrow-left-right', { size: 12 }), 'Swap reference / mating'])
              : null,
            swapBlocked
              ? el('p', { class: 'hint error-text', text: roleConflictText(first.swapCheck) })
              : null,
          ]),
        );
        if (first.roleConflict) {
          const described = describeRoleConflict(first.roleConflict);
          inspector.append(el('div', { class: 'conn-warning-box' }, [
            el('p', { text: described.cause }),
            el('p', { text: `Next step: ${described.step}` }),
          ]));
        }
      }

      if (allSameOwner) {
        const inherited = connectionGroupSettings(owner);
        inspector.append(el('p', {
          class: 'hint',
          text: inherited
            ? `Follows ${owner.name} settings, shared by all ${formatCount(owner.pairs.length)} pairs in that group. Split into a new group or move to another group to change them.`
            : `Define settings for ${owner.name} before adding pairs to it.`,
        }));
      }

      const moveSelect = el('select', { class: 'form-control', 'aria-label': 'Move selection to group' }, [
        el('option', { value: '', text: 'Move to group…' }),
        ...proj.groups
          .filter((g) => !allSameOwner || g.id !== owner.id)
          .map((g) => {
            const settings = connectionGroupSettings(g);
            const issue = settings ? connectionGroupSettingsIssue(settings, entries) : 'Define settings first';
            return el('option', {
              value: g.id,
              disabled: issue ? '' : null,
              text: `${g.name} (${issue || formatGroupSummary(g)})`,
            });
          }),
        el('option', { value: 'dismissed', text: 'Dismissed' }),
      ]);
      moveSelect.addEventListener('change', () => {
        const destination = moveSelect.value;
        moveSelect.value = '';
        if (destination) movePairsToGroup(keys, destination);
      });

      const matches = entries.length === 1
        ? matchingRolePairs(currentModel, proj.parts, allEntries(), first)
        : [];
      const sameAreaMatches = entries.length === 1
        ? sameAreaPairsInGroup(proj, first)
        : [];

      inspector.append(
        el('div', { class: 'conn-insp-actions' }, [
          entries.length === 1 && !first.cylindrical
            ? el('button', {
                type: 'button',
                class: 'tool-btn setup-confirm',
                text: connectionFasteners(first.pair).length
                  ? `Edit ${formatCount(connectionFasteners(first.pair).length)} fasteners…`
                  : 'Mount fasteners…',
                onclick: () => openFastenerEditorForEntry(first, owner),
              })
            : null,
          el('button', {
            type: 'button',
            class: 'tool-btn setup-confirm',
            text: entries.length === 1 ? 'Split into new group' : `Split ${formatCount(entries.length)} into new group`,
            onclick: () => createCustomGroup(keys),
          }),
          matches.length > 1
            ? el('button', {
                type: 'button',
                class: 'tool-btn',
                text: `Select matching faces (${formatCount(matches.length)})`,
                onclick: () => {
                  selectedPairKeys = new Set(matches.map((item) => item.key));
                  render();
                  syncOverlay();
                },
              })
            : null,
          sameAreaMatches.length > 1
            ? el('button', {
                type: 'button',
                class: 'tool-btn',
                text: `Select same area (${formatCount(sameAreaMatches.length)})`,
                onclick: () => {
                  selectedPairKeys = new Set(sameAreaMatches.map((item) => item.key));
                  render();
                  syncOverlay();
                },
              })
            : null,
          owner ? el('button', {
            type: 'button',
            class: 'tool-btn',
            text: 'Dismiss',
            onclick: () => movePairsToGroup(keys, 'dismissed'),
          }) : null,
        ]),
        el('label', { class: 'field-label' }, ['Move to existing group (adopts its settings)', moveSelect]),
      );
      return inspector;
    }

    // Case 2: Dismissed bucket selected
    if (activeGroupId === 'dismissed') {
      inspector.append(...[
        el('div', { class: 'conn-insp-head' }, [
          el('span', {
            class: 'conn-insp-tag',
            text: `Dismissed · ${formatCount(proj.dismissed.length)} ${proj.dismissed.length === 1 ? 'pair' : 'pairs'}`,
          }),
        ]),
        el('p', {
          class: 'hint',
          text: 'Dismissed auto-detected pairs are ignored by the solver. Drag any pair back onto a group or restore all below.',
        }),
        proj.dismissed.length
          ? el('button', {
              type: 'button',
              class: 'tool-btn',
              text: `Restore all ${formatCount(proj.dismissed.length)} dismissed pairs`,
              onclick: () => {
                const org = cloneOrganization();
                org.dismissed_pairs = [];
                applyMutation(currentConnections(), org);
              },
            })
          : null,
      ].filter(Boolean));
      return inspector;
    }

    // Case 3: Active group selected
    const group = proj.groups.find((g) => g.id === activeGroupId);
    if (!group) {
      inspector.append(
        el('div', { class: 'conn-insp-head' }, [
          el('span', { class: 'conn-insp-tag', text: 'Overview · all visible groups' }),
        ]),
        el('p', {
          class: 'hint',
          text: 'Hover or click any group above to inspect its settings and peek inside its sockets, or left-click a mating face directly on the 3D model.',
        }),
      );
      return inspector;
    }

    // Color swatch picker + group title
    const swatches = el('div', { class: 'conn-swatch-row', 'aria-label': 'Group color' },
      CONNECTION_GROUP_COLORS.slice(0, 8).map((hex) => {
        const btn = el('button', {
          type: 'button',
          class: `conn-swatch${group.color === hex ? ' active' : ''}`,
          title: `Group color ${hex}`,
          'aria-label': `Set color ${hex}`,
          onclick: () => recolorGroup(group.id, hex),
        });
        btn.style.background = hex;
        return btn;
      }),
    );

    inspector.append(
      el('div', { class: 'conn-insp-head' }, [
        el('span', {
          class: 'conn-insp-tag',
          text: `Group · ${formatCount(group.pairs.length)} ${group.pairs.length === 1 ? 'pair' : 'pairs'}`,
        }),
        swatches,
      ]),
      el('div', { class: 'conn-insp-title', text: group.name }),
    );

    const behavior = group.settings?.behavior ?? group.behavior;
    const friction = group.settings?.parameters.friction ?? group.friction;
    const fit = group.settings?.parameters.fit ?? group.fit;
    // Group-scope note: an action here always affects the whole part-pair group.
    const pairCountText = formatCount(group.pairs.length);
    const scopeNote = group.pairs.length === 1
      ? 'These settings apply to the single pair in this group.'
      : `These settings apply to all ${pairCountText} pairs in this group.`;
    inspector.append(el('p', {
      class: 'hint',
      text: `${scopeNote} ${CONNECTION_BEHAVIOR_INTENT.bonded} (Bonded) or ${CONNECTION_BEHAVIOR_INTENT.contact} (Push-only contact).`,
    }));
    // Behavior segmented control (compact labels kept; intent leads in the note above)
    const behaviors = [
      ['unreviewed', 'Unreviewed', null],
      ['bonded', 'Bonded', group.cylindrical
        ? 'Bonded connections between cylindrical surfaces aren’t currently available in Guided Setup.'
        : `${CONNECTION_BEHAVIOR_INTENT.bonded} (Bonded)`],
      ['contact', 'Push-only contact', `${CONNECTION_BEHAVIOR_INTENT.contact} (Push-only contact)`],
      ['dismissed', 'Dismiss', 'Remove these pairs from the solver setup'],
    ];
    inspector.append(
      el('div', { class: 'conn-behavior-seg', role: 'group', 'aria-label': 'Group behavior' },
        behaviors.map(([id, label, hint]) => el('button', {
          type: 'button',
          class: `conn-seg-btn${behavior === id ? ' active' : ''}`,
          'aria-pressed': String(behavior === id),
          disabled: id === 'bonded' && group.cylindrical ? '' : null,
          title: hint ?? undefined,
          text: label,
          onclick: () => setGroupBehavior(group.id, id),
        })),
      ),
    );

    // Clear Normal / Tangential physics summary, led by physical intent
    const physicsNote = behavior === 'bonded'
      ? `${CONNECTION_BEHAVIOR_INTENT.bonded}: normal and sliding are locked, so the joint carries tension and shear.`
      : behavior === 'contact'
        ? (friction?.mode === 'coulomb'
            ? `${CONNECTION_BEHAVIOR_INTENT.contact}: surfaces push and can separate; sliding is resisted by friction (μ = ${formatNumber(friction.mu)}).`
            : friction ? `${CONNECTION_BEHAVIOR_INTENT.contact}: surfaces push and can separate; they slide freely (μ = 0).`
            : `${CONNECTION_BEHAVIOR_INTENT.contact}: surfaces push and can separate; friction is mixed across this group.`)
        : behavior === 'mixed'
          ? 'This group currently has mixed behaviors. Pick one behavior above to unify the group.'
          : 'Unreviewed pairs stay out of the solver until you pick Bonded or Push-only contact above.';
    inspector.append(el('p', { class: 'hint conn-physics-note', text: physicsNote }));
    inspector.append(el('p', {
      class: 'hint',
      text: 'Ctrl + Shift + click a pair in this group to select every connection with the same mating area.',
    }));

    // Fastener batch mounting entry point (single visit per arm / planar interface)
    if (!group.cylindrical && group.pairs.length === 1) {
      const onlyPair = group.pairs[0];
      const pairFasteners = connectionFasteners(onlyPair.pair);
      inspector.append(
        el('div', { class: 'conn-fastener-summary-card' }, [
          el('div', { class: 'conn-fastener-summary-head' }, [
            el('strong', { text: 'Fastened with screws / pins' }),
            el('button', {
              type: 'button',
              class: 'tool-btn setup-confirm',
              text: pairFasteners.length
                ? `Edit ${formatCount(pairFasteners.length)} fasteners…`
                : 'Mount fasteners…',
              onclick: () => openFastenerEditorForEntry(onlyPair, group),
            }),
          ]),
          el('p', {
            class: 'hint',
            text: pairFasteners.length
              ? summarizeFasteners(pairFasteners)
              : 'Add bolts (threaded hole / insert pocket) or locating pins across this contact interface in one step.',
          }),
        ]),
      );
    }

    // Contact editors (Friction with recommended material preset + Fit)
    if (behavior === 'contact') {
      const contactControls = el('div', { class: 'connection-controls' });
      contactControls.append(
        frictionEditor(
          friction,
          (value) => updateGroupContactParameter(group.id, 'friction', value),
          `Friction for ${group.name}`,
          [],
          group.recommendedPresetId,
        ),
        fitEditor(
          fit,
          group.cylindrical || ['radial', 'diametral'].includes(fit?.convention),
          (value) => updateGroupContactParameter(group.id, 'fit', value),
          `${group.pairs.length} ${group.pairs.length === 1 ? 'contact' : 'contacts'}`,
        ),
      );
      inspector.append(contactControls);
      // Subtle provenance hint when the friction value is assumed/borrowed
      // rather than entered for this surface pair (full basis stays in the
      // friction editor's provenance popover).
      if (friction?.mode === 'coulomb' && friction?.provenance && friction.provenance.kind !== 'user-entered') {
        inspector.append(el('p', {
          class: 'hint conn-physics-note',
          text: `Assumed μ = ${formatNumber(friction.mu)} (surface finish or oxide can change slip).`,
        }));
      }
    }

    // Shared-face warning
    if (group.sharedFaceIds.length) {
      inspector.append(el('div', { class: 'conn-warning-box' }, [
        el('p', {
          class: 'hint',
          text: `${formatCount(group.sharedFaceIds.length)} ${group.sharedFaceIds.length === 1 ? 'face carries' : 'faces carry'} both glued and pressing connections. A flat face can be the reference side for both only where their patches do not overlap.`,
        }),
        el('button', {
          type: 'button',
          class: 'tool-btn',
          text: 'Highlight shared reference faces',
          onclick: () => {
            diagnosticPrimaryFaces = { faceIds: group.sharedFaceIds, color: '#f59e0b' };
            syncOverlay();
          },
        }),
      ]));
    }

    // Adjacent-edge mixed-behavior guardrail
    if (group.adjacentMixedCount > 0) {
      inspector.append(el('div', { class: 'conn-warning-box' }, [
        el('p', {
          class: 'hint',
          text: 'Faces sharing an edge on the same body-to-body joint mix glued and pressing behavior. The two behaviors can fight across the shared edge and lock the joint, so keep one consistent behavior on this joint.',
        }),
      ]));
    }

    return inspector;
  }

  let bodyContainer = null;

  function syncGestureCard() {
    const card = typeof document !== 'undefined'
      ? document.querySelector('.conn-gesture-card[data-conn-gestures]')
      : null;
    if (!card) return;
    const mode = fastenerEditor ? 'fastener' : manualPickMode ? 'manual' : 'default';
    if (card.dataset.connGestures === mode) return;
    card.dataset.connGestures = mode;
    const list = card.querySelector('.conn-gesture-list');
    if (list) list.replaceChildren(...connectionGestureItems(mode));
  }

  function renderEditor() {
    syncGestureCard();
    const hasTarget = activeGroupId || selectedPairKeys.size || manualPickMode || fastenerEditor;
    if (!hasTarget) {
      editorRoot.hidden = true;
      editorRoot.textContent = '';
      return;
    }
    editorDismissed = false;
    const previousScroll = editorRoot.querySelector('.conn-inspector')?.scrollTop ?? 0;
    const inspector = renderInspector(currentProjection);
    const footer = fastenerEditor
      ? renderFastenerFooter(currentProjection)
      : (!manualPickMode && activeGroupId !== 'dismissed')
        ? el('div', { class: 'setup-editor-footer' }, [
            el('button', {
              type: 'button',
              class: 'tool-btn setup-confirm setup-editor-confirm',
              text: 'Confirm',
              onclick: closeEditor,
            }),
          ])
        : null;
    editorRoot.hidden = false;
    editorRoot.replaceChildren(
      el('div', { class: 'mat-editor-head' }, [
        el('div', {
          class: 'mat-editor-title',
          text: fastenerEditor ? 'Mount fasteners' : 'Connection settings',
        }),
        el('div', { class: 'mat-editor-head-actions' }, [el('button', {
          type: 'button', class: 'tool-btn conn-icon-btn', title: 'Close connection settings',
          'aria-label': 'Close connection settings', onclick: closeEditor,
        }, [icon('x', { size: 14 })])]),
      ]),
      inspector,
      ...(footer ? [footer] : []),
    );
    inspector.scrollTop = previousScroll;
  }

  function renderTreeAndInspector() {
    if (!bodyContainer || !currentProjection) return;
    const prevScroll = bodyContainer.querySelector('.conn-tree')?.scrollTop ?? 0;
    const tree = renderTree(currentProjection);
    const actions = renderActionBar(currentProjection);
    bodyContainer.replaceChildren(tree, actions);
    renderEditor();
    tree.scrollTop = prevScroll;
  }

  function render() {
    const reopenMenu = Boolean(open && currentProjection && ui.overflowOpen());
    const prevConfirm = confirmResetPending;
    ui.hideOverflow();
    root.hidden = !open;
    if (!open || !currentProjection) {
      ui.forgetOverflow();
      root.textContent = '';
      return;
    }
    if (reopenMenu) confirmResetPending = prevConfirm;
    root.classList.toggle('collapsed', collapsed);
    if (collapsed) {
      renderEditor();
      root.replaceChildren(renderHeader(currentProjection));
      if (reopenMenu) ui.reopenOverflow();
      return;
    }
    const prevTreeScroll = root.querySelector('.conn-tree')?.scrollTop ?? 0;
    const head = renderHeader(currentProjection);
    const toolbar = renderFilterBar(currentProjection);
    bodyContainer = el('div', { class: 'conn-win-body' });
    renderTreeAndInspector();
    root.replaceChildren(head, toolbar, bodyContainer);
    if (reopenMenu) ui.reopenOverflow();
    const tree = bodyContainer.querySelector('.conn-tree');
    if (tree) tree.scrollTop = prevTreeScroll;
  }

  function resetSession() {
    editorDismissed = false;
    ui.solo = null;
    hoveredGroupId = null;
    hoveredPairKey = null;
    query = '';
    ui.peek = true;
    ui.neutralClay = true;
    manualPickMode = false;
    manualPrimaryRef = null;
    fastenerEditor = null;
    fastenerPreviewToken += 1;
    diagnosticPrimaryFaces = null;
    confirmResetPending = false;
    renamingGroupId = null;
    ui.hideOverflow();
  }

  return {
    render(state) {
      const shouldOpen = Boolean(
        state.mode === 'setup' &&
        state.setupTask?.kind === 'connections' &&
        state.model?.assembly &&
        state.draft?.physical,
      );
      const modelId = state.geometry?.model_id ?? state.model?.name ?? null;
      if (modelId !== lastModelId) {
        lastModelId = modelId;
        clearEphemeralForModelChange();
      }
      const wasOpen = open;
      open = shouldOpen;
      if (!open) {
        if (wasOpen) {
          editorRoot.hidden = true;
          editorRoot.textContent = '';
        }
        ui.forgetOverflow();
        currentModel = null;
        currentPhysical = null;
        currentOrganization = null;
        currentProjection = null;
        root.hidden = true;
        if (wasOpen) {
          ui.solo = null;
          hoveredGroupId = null;
          hoveredPairKey = null;
          manualPickMode = false;
          manualPrimaryRef = null;
          fastenerEditor = null;
          fastenerPreviewToken += 1;
          diagnosticPrimaryFaces = null;
          callbacks.setOverlay(null);
        }
        return;
      }

      currentModel = state.model;
      if (!wasOpen) editorDismissed = false;
      currentPhysical = state.draft.physical;
      currentOrganization = state.draft.connectionOrganization ?? { groups: [], dismissed_pairs: [] };
      currentProjection = projectConnections(currentModel, currentPhysical, currentOrganization);
      ensureValidSelection();
      render();
      syncOverlay();
    },
    getProjection: () => currentProjection,
    closeEditor,
    useNeutralClay: () => ui.neutralClay,
    isManualPickActive: () => open && manualPickMode,
    getManualPrimaryRef: () => (open ? manualPrimaryRef : null),
    handleViewportPick,
    handleViewportHover,
    syncOverlay,
    resetSession,
    resetSessionState: resetSession,
  };
}
