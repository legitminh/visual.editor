/** Give the button inside a Keyflow control its name, pressed state and tooltip, which Keyflow's buttons do not take. */
export function buttonAttributes(node: HTMLElement, attributes: Record<string, string | boolean | undefined>) {
  const apply = (next: Record<string, string | boolean | undefined>) => {
    const button = node.querySelector('button');
    if (!button) return;
    for (const [name, value] of Object.entries(next)) {
      if (value === undefined) button.removeAttribute(name); else button.setAttribute(name, String(value));
    }
  };
  apply(attributes);
  return { update: apply };
}
