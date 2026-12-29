import { el } from './dom.js';
import { provenanceDetails } from './provenance.js';
import { createMaterialResponseControls } from './material-response.js';

const label = (text, input) => el('label', { class: 'field-label' }, [text, input]);

export function bodyMaterialOptions(
  id,
  assignment,
  edit,
  response = createMaterialResponseControls(edit),
) {
  if (!assignment?.material) return null;
  const { material, plasticity, print_bed_face, print_configuration } = assignment;
  const density = el('input', {
    type: 'number',
    class: 'form-control',
    min: '0.001',
    max: '30000',
    step: 'any',
    value: material.density_kg_m3,
    onchange(event) {
      if (!event.target.checkValidity() || !Number.isFinite(event.target.valueAsNumber)) return;
      edit({
        material: {
          ...material,
          density_kg_m3: event.target.valueAsNumber,
          density_provenance: {
            kind: 'user-entered',
            source: null,
            conditions: 'Entered for this body',
            rationale: 'Overrides the preset density in the self-weight calculation',
          },
        },
      });
    },
  });
  response.render({
    material,
    plasticity,
    printBedFace: print_bed_face,
    printConfiguration: print_configuration,
  });
  return el('details', { class: 'refine-area', open: plasticity ? '' : null }, [
    el('summary', { text: `Body ${id} · ${plasticity ? 'elastoplastic' : 'elastic'}` }),
    label('Density · kg/m³', density),
    provenanceDetails(material.density_provenance, 'density', 'Density basis'),
    response.root,
  ]);
}
