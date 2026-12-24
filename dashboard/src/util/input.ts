// How this device is used: decided once, when the page loads.

// Touch screens say "Tap", mice say "Click".
export const PRESS = typeof window !== 'undefined' && window.matchMedia('(hover: none)').matches ? 'Tap' : 'Click';

// Phones and tablets get the battery-saver live rate by default.
export const TOUCH = typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;
