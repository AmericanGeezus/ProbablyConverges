import { Color, Mesh, MeshBasicMaterial, PlaneGeometry, PMREMGenerator, Scene } from 'three';

// Bright cards against a dim room produce distinct reflections on polished
// surfaces while the prefiltered map softens them on rough surfaces.
export function createStudioEnvironment(renderer) {
  const room = new Scene();
  room.background = new Color().setScalar(0.035);
  const panel = new PlaneGeometry();
  const cards = [
    [[-0.9, -1, 1.2], 14, 6, 3.2],
    [[0.16, 0.07, 1], 11, 7, 2.8],
    [[1, 0.35, 0.12], 7, 13, 2.1],
    [[-0.2, 1, 0.38], 10, 8, 1.4],
    [[0.2, 0.25, -1], 8, 5, 0.6],
  ];
  for (const [direction, width, height, radiance] of cards) {
    const material = new MeshBasicMaterial({ color: new Color().setScalar(radiance), toneMapped: false });
    const card = new Mesh(panel, material);
    card.position.fromArray(direction).setLength(14);
    card.up.set(0, 0, 1);
    card.lookAt(0, 0, 0);
    card.scale.set(width, height, 1);
    room.add(card);
  }
  const generator = new PMREMGenerator(renderer);
  try {
    return generator.fromScene(room, 0, 0.1, 32, { size: 128 });
  } finally {
    generator.dispose();
    panel.dispose();
    for (const card of room.children) card.material.dispose();
  }
}
