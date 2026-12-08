// Workout (.zwo) and ride (.tcx / .gpx) files are read as XML with DOMParser. Under the page's
// Trusted Types policy (build.mjs CSP) DOMParser only takes trusted text, so this one named policy
// passes the file through: the parsed document is inert (never put in the page, nothing in it runs).
type XmlPolicy = { createHTML(text: string): unknown };
type TrustedTypesFactory = { createPolicy(name: string, rules: { createHTML(text: string): string }): XmlPolicy };

export const XML_POLICY = 'x2max-xml';      // the name build.mjs allows
let policy: XmlPolicy | null | undefined;

export function parseXml(text: string, type: DOMParserSupportedType = 'application/xml'): Document {
  if (policy === undefined) {
    const tt = (globalThis as { trustedTypes?: TrustedTypesFactory }).trustedTypes;
    policy = tt ? tt.createPolicy(XML_POLICY, { createHTML: s => s }) : null;
  }
  return new DOMParser().parseFromString((policy ? policy.createHTML(text) : text) as string, type);
}
