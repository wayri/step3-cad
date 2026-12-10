const workflows = {
  section: {
    file: 'section.png',
    alt: 'Hatched cutaway of a gearbox showing gears, shafts and bearings in step3 CAD',
    caption: 'Move a section plane through the model to expose gears, shafts, and bearings.',
  },
  finish: {
    file: 'finish.png',
    alt: 'Gearbox finished in satin metal with roughness and metalness controls visible',
    caption: 'Try satin metal, polished metal, matte polymer, or gloss paint and adjust the finish live.',
  },
  drawing: {
    file: 'drawing.png',
    alt: 'Engineering drawing of a mounting plate open in the step3 CAD drawing workspace',
    caption: 'Open engineering drawings in the same workspace and move between sheets.',
  },
  review: {
    file: 'review.png',
    alt: 'Assembly with an arrow and text annotation beside the saved review views panel',
    caption: 'Store inspection findings as named review views, each with its own camera and markup.',
  },
  profile: {
    file: 'face-profile.png',
    alt: 'Extruded rectangular solid created from an extracted planar face profile',
    caption: 'Export a planar face to DXF or start an editable profile project from its boundary.',
  },
};
const image = document.querySelector('#workflow-image');
const caption = document.querySelector('#workflow-caption');
const buttons = [...document.querySelectorAll('[data-view]')];
for (const button of buttons) {
  button.addEventListener('click', () => {
    const view = workflows[button.dataset.view];
    image.src = 'assets/' + view.file;
    image.alt = view.alt;
    caption.textContent = view.caption;
    for (const choice of buttons) choice.setAttribute('aria-pressed', String(choice === button));
  });
}
