// Chromium test viewport dimensions in CSS pixels, independent of component styles.
const viewport = (width,height) => ({width,height})
export const standard = viewport(400,300)
export const idle = viewport(400,350)
export const phone = viewport(390,780)
const offset = 0
export const notes = {id:'notes',offset}
