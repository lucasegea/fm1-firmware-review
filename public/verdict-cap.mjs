// Pure verdict cap. Shared by lib/verdict.mjs (server) and the page (imported files).
// Browser-servable: no node imports, no I/O.
//
// Rule: never INSTALAR unless autor_leido && comunidad_leida && !incompleto.
// Anything else that claims INSTALAR is capped to INSTALAR CON CUIDADO, with a note saying why.

export const VEREDICTOS = Object.freeze(['INSTALAR', 'INSTALAR CON CUIDADO', 'NO INSTALAR']);

const SIN_EVIDENCIA = 'sin evidencia suficiente, no instales por este informe';

function reasons({ autor_leido, comunidad_leida, incompleto }) {
  const out = [];
  if (incompleto !== false) out.push('la revisión quedó incompleta');
  if (autor_leido !== true) out.push('no se pudo leer ninguna fuente del autor');
  if (comunidad_leida !== true) out.push('no se pudo leer la comunidad (foros, Discord, Reddit)');
  return out;
}

/**
 * @param {{veredicto:string, autor_leido:boolean, comunidad_leida:boolean, incompleto:boolean, nota:string}} input
 * @returns {{veredicto:string, nota:string, capped:boolean}}
 */
export function capVerdict(input) {
  const { veredicto, nota } = input ?? {};
  const base = typeof nota === 'string' ? nota : '';

  if (!VEREDICTOS.includes(veredicto)) {
    return { veredicto: 'NO INSTALAR', nota: SIN_EVIDENCIA, capped: true };
  }
  if (veredicto !== 'INSTALAR') {
    return { veredicto, nota: base, capped: false };
  }
  const why = reasons(input);
  if (why.length === 0) {
    return { veredicto, nota: base, capped: false };
  }
  const prefix = `Tope aplicado: ${why.join('; ')}.`;
  const nuevaNota = base.startsWith(prefix) ? base : base ? `${prefix} ${base}` : prefix;
  return { veredicto: 'INSTALAR CON CUIDADO', nota: nuevaNota, capped: true };
}
