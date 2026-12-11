import { createHash } from 'node:crypto';

export const DIAGRAM_ENGINES = Object.freeze(['geogebra','desmos','circuitlab','phet','inkscape','molview','chemsketch']);

const escapeXml = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
const normalized = value => String(value ?? '').toLowerCase().replace(/\s+/g, ' ').trim();

export function routeDiagramEngine({ diagramType, questionText } = {}) {
  const text = normalized(`${diagramType ?? ''} ${questionText ?? ''}`);
  if (/\b(circuit|resistor|capacitor|inductor|battery|electric network|kirchhoff|wheatstone)\b/.test(text)) return 'circuitlab';
  if (/\b(chemical reaction|reaction scheme|reactant|product|reagent|oxidation|reduction|combustion|equation of reaction)\b/.test(text)) return 'chemsketch';
  if (/\b(molecule|molecular|smiles|benzene|alkane|alkene|organic structure|bond-line|stereochem)\b/.test(text)) return 'molview';
  if (/\b(graph|plot|u\s*\(\s*x|f\s*[-–]\s*t|p\s*[-–]\s*t|thermodynamic|p-v|v-t|isotherm|adiabatic)\b/.test(text)) return 'desmos';
  if (/\b(circle|tangent|coordinate geometry|conic|parabola|ellipse|hyperbola)\b/.test(text)) return 'geogebra';
  if (/\b(spring|pendulum|oscillation|wave|track|simple harmonic|shm)\b/.test(text)) return 'phet';
  if (/\b(inclined plane|pulley|free body|fbd|ray optics|lens|mirror|mechanic|friction|projectile|block on)\b/.test(text)) return 'inkscape';
  return 'inkscape';
}

export function sanitizeSvg(svgMarkup) {
  if (typeof svgMarkup !== 'string' || !svgMarkup.trim()) throw new TypeError('svgMarkup must be a non-empty string.');
  let svg = svgMarkup.replace(/<!--[\s\S]*?-->/g, '').replace(/^\s*<\?xml[^?]*\?>\s*/i, '');
  if (/<!DOCTYPE|<!ENTITY/i.test(svg)) throw new Error('SVG document types and entities are not permitted.');
  svg = svg.replace(/<\s*(script|foreignObject)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '');
  svg = svg.replace(/<\s*(script|foreignObject)\b[^>]*\/?>/gi, '');
  svg = svg.replace(/\s+on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  svg = svg.replace(/\s+xlink:href\s*=\s*(["'])\s*https?:[^"']*\1/gi, '');
  svg = svg.replace(/\s+(?:href)\s*=\s*(["'])\s*https?:[^"']*\1/gi, '');
  svg = svg.replace(/javascript\s*:/gi, '');
  if (!/^\s*<svg\b/i.test(svg)) throw new Error('Sanitized content is not an SVG document.');
  return svg;
}

function safeLabel(label, index) {
  const text = String(label ?? `Label ${index + 1}`).slice(0, 120);
  return text;
}

export function buildDeterministicScientificDiagram({ engine, diagramType, questionText, requiredLabels = [] } = {}) {
  if (!DIAGRAM_ENGINES.includes(engine)) throw new TypeError(`Unsupported diagram engine: ${engine}`);
  if (!Array.isArray(requiredLabels)) throw new TypeError('requiredLabels must be an array.');
  const labels = requiredLabels.slice(0, 16).map(safeLabel);
  const hash = createHash('sha256').update(`${engine}| ${diagramType}| ${questionText}| ${labels.join('|')}`).digest('hex').slice(0, 12);
  const title = escapeXml(diagramType || 'Scientific diagram');
  const labelNodes = labels.map((label, i) => `<text x="64" y="${150 + i * 28}" font-family="Arial,sans-serif" font-size="18" fill="#172033">${escapeXml(label)}</text>`).join('');
  const svg = sanitizeSvg(`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800" viewBox="0 0 1200 800" role="img" aria-labelledby="title"><title id="title">${title}</title><rect width="1200" height="800" fill="#fff"/><text x="64" y="64" font-family="Arial,sans-serif" font-size="26" font-weight="700" fill="#111827">${title}</text><text x="64" y="104" font-family="Arial,sans-serif" font-size="14" fill="#64748b">Schematic placeholder · verify geometry and values against the source question</text><g stroke="#334155" stroke-width="4" fill="none"><path d="M80 650 H1120"/><path d="M600 180 V650"/></g><g fill="#0f172a">${labelNodes}</g><text x="64" y="750" font-family="Arial,sans-serif" font-size="12" fill="#64748b">Deterministic draft ${hash}; not a claim of an external simulator run.</text></svg>`);
  const spec = {
    schema_version: '1.0', subject: 'scientific', diagram_type: diagramType || 'unspecified',
    purpose: 'deterministic schematic draft', source_question: String(questionText || ''),
    tool_route: engine, labels: labels.map((text, i) => ({ id: `label_${i + 1}`, text })),
    scientific_constraints: ['No unstated measurements, scale, polarity, or vector directions are inferred.'],
    unresolved_assumptions: ['Geometry and scientific relationships require question-specific verification.']
  };
  let toolExport;
  switch (engine) {
    case 'geogebra': toolExport = { format: 'geogebra_commands', commands: ['A=(0,0)', 'B=(4,0)', 'Segment(A,B)'], note: 'Starter construction only; adapt to the canonical spec.' }; break;
    case 'desmos': toolExport = { format: 'graph_state_json', graph_state_json: { version: 11, graph: { bounds: { left: -10, right: 10, bottom: -10, top: 10 }, expressions: { list: [] } } } }; break;
    case 'circuitlab': toolExport = { format: 'spice_netlist', spice_netlist: '* Draft only - component values and connectivity must be supplied by verified spec\n.end' }; break;
    case 'phet': toolExport = { format: 'phet_simulation_ref', simulation_ref: null, note: 'Select a verified existing PhET simulation; no simulation execution is claimed.' }; break;
    case 'molview': toolExport = { format: 'smiles', smiles: null, note: 'A chemically valid SMILES string requires a resolved molecular structure.' }; break;
    case 'chemsketch': toolExport = { format: 'chemsketch_spec', chemsketch_spec: { atoms: [], bonds: [], reactions: [], unresolved: true } }; break;
    default: toolExport = { format: 'inkscape_svg_layers', layers: [{ id: 'background', label: 'Background' }, { id: 'diagram', label: 'Diagram' }, { id: 'annotations', label: 'Annotations' }], svg };
  }
  return { svg, spec, toolExport };
}
