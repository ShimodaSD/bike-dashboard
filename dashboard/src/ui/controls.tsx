// Small pieces shared by the buttons of every page.


// Buttons that need a second press: useArmed in hooks/hooks.ts.
// Armed look: red fill plus a bar that drains over the 4 s, so the timeout is visible.
export const armedCls = (armed: boolean, base = '') => (armed ? `${base} danger armed`.trim() : base);

export const Kbd = ({ k }: { k: string }) => <kbd aria-hidden="true">{k}</kbd>;
