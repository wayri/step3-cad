const workflows = {
  create: {
    file: 'new-project.png',
    alt: 'New project menu with templates for parts, assemblies and blank designs',
    caption: 'New project → Arrange → Ctrl+S · Experimental editing',
  },
  section: {
    file: 'section.png',
    alt: 'Hatched cutaway of a gearbox showing gears, shafts and bearings in step3 CAD',
    caption: 'Gearbox cutaway with hatched faces',
  },
  finish: {
    file: 'finish.png',
    alt: 'Gearbox finished in satin metal with roughness and metalness controls visible',
    caption: 'Satin metal with live finish controls',
  },
  drawing: {
    file: 'drawing.png',
    alt: 'Engineering drawing of a mounting plate open in the step3 CAD drawing workspace',
    caption: 'Mounting plate drawing',
  },
  review: {
    file: 'review.png',
    alt: 'Assembly with an arrow and text annotation beside the saved review views panel',
    caption: 'A named review with arrows and text',
  },
  profile: {
    file: 'face-profile.png',
    alt: 'Extruded rectangular solid created from an extracted planar face profile',
    caption: 'A planar face reused as a solid profile',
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
