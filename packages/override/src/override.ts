// override.js: resuelve una entidad override/entity con su override/behavior
// siguiendo el algoritmo del README (secciones «Paso 1» a «Paso 6»).

import { matcherFor, defaultMatchers, type Matcher } from "./matchers.ts";

export { literal, locale, PlainDate, PlainDateTime, ZonedDateTime, PlainYearMonth, PlainMonthDay, PlainTime, PlainZoned, semver, matcherFor, withLogic, defaultMatchers, type Matcher } from "./matchers.ts";

export type Operation = "override" | "replace" | "sum" | "subtract" | "multiply" | "divide" | "customize";

/**
 * Reducer propio de una dimensión (solo en código: no es JSON). Recibe el valor acumulado
 * y el operando del override, y devuelve el nuevo valor.
 */
export type Reducer = (current: any, operand: any, ctx: ReducerContext) => unknown;

export interface ReducerContext {
  key: string;
  when: Record<string, string>;
}

export interface Option {
  value: string;
  label?: string;
  available?: boolean;
}

export interface Dimension {
  key: string;
  label?: string;
  /**
   * Extensión exclusiva de override.js (no es parte del estándar).
   * Elige el matcher de la dimensión: `"locale"` (Intl.Locale: `es-CL` hace match
   * con `es`), `"PlainDate"`, `"PlainDateTime"`, `"ZonedDateTime"`, `"PlainYearMonth"`, `"PlainMonthDay"`, `"PlainTime"` (como Temporal, con rangos y operadores), `"PlainZoned"` (compara solo la zona) y `"semver"` (versiones y rangos de semver), directamente
   * una función `Matcher` propia (solo en código: no es JSON).
   * Sin `type`, la comparación es literal.
   */
  type?: string | Matcher;
  /** Operación estándar, o un reducer `(a, b) => c` propio (extensión de override.js). */
  behavior: Operation | Reducer;
  operations?: Record<string, Operation | Reducer>;
  min: number;
  max: number;
  default?: string[];
  options: Option[];
}

export interface Behavior {
  kind: "override/behavior";
  id: string;
  label?: string;
  dimensions: Dimension[];
}

export interface OverrideRule {
  when: Record<string, string>;
  values: Record<string, unknown>;
}

export interface Entity {
  kind: "override/entity";
  id: string;
  behavior: string;
  defaults: Record<string, any>;
  overrides?: OverrideRule[];
}

export type Selection = Record<string, string[]>;

/** Un paso de la resolución: cómo se obtuvo cada valor seleccionado o calculado. */
export type TraceStep =
  | {
      step: "selection";
      dimension: string;
      /** De dónde salió la elección: lo pedido, los `default` del comportamiento o nada. */
      source: "picked" | "default" | "none";
      requested: string[];
      chosen: string[];
      discarded: { value: string; reason: "unknown" | "unavailable" }[];
    }
  | { step: "defaults"; keys: string[] }
  | {
      step: "override" | "replace" | "sum" | "subtract" | "multiply" | "divide";
      key: string;
      when: Record<string, string>;
      /** Posición del override en `entity.overrides`. */
      index: number;
      operand: unknown;
      from: unknown;
      to: unknown;
      /** `true` si la operación venía declarada en el valor (`{ "override": 90 }`). */
      inline?: boolean;
    }
  | { step: "reducer"; key: string; when: Record<string, string>; index: number; operand: unknown; from: unknown; to: unknown }
  | { step: "customization"; dimension: string; chosen: string[] };

export interface OverrideResult {
  values: Record<string, any>;
  selection: Selection;
  customization: Selection;
  complete: boolean;
  incomplete: string[];
  soldOut: boolean;
  /** Pasos en el orden en que se aplicaron. */
  trace: TraceStep[];
}

export type ArithmeticOperation = "sum" | "subtract" | "multiply" | "divide";

const isObj = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);

type StandardReducer = (current: any, operand: any, ctx?: ReducerContext) => unknown;

function arithmetic(op: ArithmeticOperation): StandardReducer {
  return (a, b, ctx) => {
    if (typeof a !== "number" || typeof b !== "number") {
      const where = ctx ? `${ctx.key}: ` : "";
      throw new TypeError(`${where}${op} requiere números; usa un reducer (behavior como función) para otros valores`);
    }
    return op === "multiply" ? a * b : op === "divide" ? a / b : op === "sum" ? a + b : a - b;
  };
}

/**
 * Operaciones estándar como reducers: `override.behaviors.sum`, etc. Se pueden usar como
 * `behavior` de una dimensión, componer dentro de un reducer propio o llamar directo.
 * Usadas como `behavior`, el motor las trata igual que su nombre (`"sum"`).
 */
export const behaviors = {
  override: (a, b) => (isObj(a) && isObj(b) ? { ...a, ...structuredClone(b) } : structuredClone(b)),
  replace: (_a, b) => structuredClone(b),
  sum: arithmetic("sum"),
  subtract: arithmetic("subtract"),
  multiply: arithmetic("multiply"),
  divide: arithmetic("divide"),
} satisfies Record<Exclude<Operation, "customize">, StandardReducer>;

const NAME_OF = new Map<Function, Exclude<Operation, "customize">>(
  Object.entries(behaviors).map(([n, f]) => [f, n as Exclude<Operation, "customize">]),
);

/** Fase en que corre cada reducer: 1 override/replace, 2 multiply/divide, 3 sum/subtract, 4 propios. */
const PHASE_OF: Record<string, number> = { override: 1, replace: 1, multiply: 2, divide: 2, sum: 3, subtract: 3 };
const phaseOf = (r: Function) => PHASE_OF[NAME_OF.get(r) ?? ""] ?? 4;


const INLINE_OPS = Object.keys(behaviors) as (keyof typeof behaviors)[];

/**
 * Operación declarada en el valor: `{ "sum": 30 }`, `{ "override": 90 }`. Es un objeto con
 * exactamente una clave y esa clave es una operación estándar. Para guardar un objeto literal
 * con esa forma se envuelve: `{ "override": { "sum": 30 } }`.
 */
function inlineOperation(v: unknown): { op: keyof typeof behaviors; operand: unknown } | undefined {
  if (!isObj(v)) return undefined;
  const keys = Object.keys(v);
  const op = keys[0] as keyof typeof behaviors;
  return keys.length === 1 && INLINE_OPS.includes(op) ? { op, operand: v[op] } : undefined;
}

const OFF = new Set(["0", "false", "off", "no"]);

/**
 * El trace está activo por defecto. Se apaga con `OVERRIDE_TRACE=0|false|off|no`:
 * como variable de ambiente (Node, Bun) o como `globalThis.OVERRIDE_TRACE` (navegador).
 * Con el trace apagado, `result.trace` es `[]`.
 */
function traceEnabled(): boolean {
  const g = globalThis as any;
  const raw = g.OVERRIDE_TRACE ?? g.process?.env?.OVERRIDE_TRACE;
  return raw === undefined || raw === null || !(raw === false || OFF.has(String(raw).toLowerCase()));
}

function completeSelection(
  behavior: Behavior,
  picked: Selection,
  emit: (s: TraceStep) => void,
) {
  const selection: Selection = {};
  const incomplete: string[] = [];
  for (const d of behavior.dimensions) {
    const isOpt = (o: Option, v: string) => matcherFor(d.type)(o.value, v);
    const valid = (v: string) => d.options.some((o) => isOpt(o, v) && o.available !== false);
    const source = picked[d.key] ? "picked" : d.default ? "default" : "none";
    const requested = [...new Set(picked[d.key] ?? d.default ?? [])];
    const chosen = requested.filter(valid);
    emit({
      step: "selection",
      dimension: d.key,
      source,
      requested,
      chosen,
      discarded: requested
        .filter((v) => !valid(v))
        .map((value) => ({
          value,
          reason: d.options.some((o) => isOpt(o, value)) ? ("unavailable" as const) : ("unknown" as const),
        })),
    });
    if (chosen.length > d.max) {
      throw new RangeError(`${d.key}: se eligieron ${chosen.length} opciones y el máximo es ${d.max}`);
    }
    if (chosen.length < d.min) incomplete.push(d.key);
    selection[d.key] = chosen;
  }
  return { selection, incomplete };
}

/** Reducer que aplica el override `ov` a la clave `key`. Siempre devuelve una función. */
function operationFor(entity: Entity, behavior: Behavior, ov: OverrideRule, key: string, operand: unknown): Reducer {
  const reducers = Object.keys(ov.when).flatMap((dk) => {
    const d = behavior.dimensions.find((x) => x.key === dk)!;
    const op = d.operations?.[key] ?? d.behavior;
    const r: Reducer | undefined = typeof op === "function" ? op : op === "customize" ? undefined : behaviors[op];
    return r ? [r] : [];
  });
  // Un reducer propio manda sobre las operaciones estándar.
  const custom = reducers.find((r) => !NAME_OF.has(r));
  if (custom) return custom;
  // La aritmética estándar solo opera números (el valor por defecto y el operando).
  // Con cualquier otro valor la clave se reemplaza o combina, salvo que un reducer diga otra cosa.
  const arith = reducers.find((r) => phaseOf(r) === 2 || phaseOf(r) === 3);
  if (arith && typeof entity.defaults[key] === "number" && typeof operand === "number") return arith;
  return reducers.includes(behaviors.replace) ? behaviors.replace : behaviors.override;
}

/** Resuelve una variación de `entity` según `behavior` y las opciones elegidas en `picked`. */
export function override(entity: Entity, behavior: Behavior, picked: Selection = {}): OverrideResult {
  if (entity.behavior !== behavior.id) {
    throw new Error(`la entidad ${entity.id} usa el comportamiento ${entity.behavior}, no ${behavior.id}`);
  }
  const trace: TraceStep[] = [];
  const emit = traceEnabled() ? (s: TraceStep) => void trace.push(s) : () => {};
  const { selection, incomplete } = completeSelection(behavior, picked, emit);
  const values: Record<string, any> = structuredClone(entity.defaults);
  emit({ step: "defaults", keys: Object.keys(values) });

  const matched = (entity.overrides ?? [])
    .map((ov, index) => ({ ov, index }))
    .filter(({ ov }) =>
      Object.entries(ov.when).every(([k, v]) => {
        const d = behavior.dimensions.find((x) => x.key === k);
        return selection[k]?.some((c) => matcherFor(d?.type)(v, c));
      }),
    );

  // Fases: 1 override/replace (de menos a más condiciones), 2 multiply/divide, 3 sum/subtract
  // y 4 reducers propios. Dentro de cada fase, orden de lista; los agregados se acumulan.
  const bySpecificity = [...matched].sort(
    (a, b) => Object.keys(a.ov.when).length - Object.keys(b.ov.when).length || a.index - b.index,
  );
  for (const phase of [1, 2, 3, 4]) {
    for (const { ov, index } of phase === 1 ? bySpecificity : matched) {
      for (const [k, v] of Object.entries(ov.values)) {
        if (inlineOperation(v)) continue;
        const reduce = operationFor(entity, behavior, ov, k, v);
        if (phaseOf(reduce) !== phase) continue;
        const from = phase === 1 ? structuredClone(values[k]) : values[k];
        values[k] = reduce(values[k], v, { key: k, when: ov.when });
        const step = NAME_OF.get(reduce) ?? "reducer";
        emit({ step, key: k, when: ov.when, index, operand: v, from, to: phase === 1 ? structuredClone(values[k]) : values[k] } as TraceStep);
      }
    }
  }

  // Fase 5: operaciones declaradas en el valor. Corren al final, de menos a más condiciones,
  // y mandan sobre lo que hayan hecho las dimensiones.
  for (const { ov, index } of bySpecificity) {
    for (const [k, v] of Object.entries(ov.values)) {
      const inline = inlineOperation(v);
      if (!inline) continue;
      const from = structuredClone(values[k]);
      values[k] = behaviors[inline.op](values[k], inline.operand, { key: k, when: ov.when });
      emit({ step: inline.op, key: k, when: ov.when, index, operand: inline.operand, from, to: structuredClone(values[k]), inline: true } as TraceStep);
    }
  }

  const customization: Selection = {};

  for (const d of behavior.dimensions) {
    if (d.behavior === "customize") {
      customization[d.key] = selection[d.key];
      emit({ step: "customization", dimension: d.key, chosen: selection[d.key] });
    }
  }

  return {
    values,
    selection,
    customization,
    complete: incomplete.length === 0,
    incomplete,
    soldOut: typeof values.stock === "number" && values.stock <= 0,
    trace,
  };
}

override.behaviors = behaviors;
/** Los matchers incluidos por nombre: `override.matchers.literal`, `override.matchers.semver`… (mismo objeto que `defaultMatchers`). */
override.matchers = defaultMatchers;

export default override;
