// Verifica que src/override.js produce los resultados documentados en el README.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readJSON } from "./helpers.js";

import { override } from "../src/override.ts";

const resolve = (e: any, b: any, picked?: any) => override(e, b, picked).values;

const ropa = readJSON("examples/behaviors/ropa.json");
const hamburguesa = readJSON("examples/behaviors/hamburguesa.json");
const polera = readJSON("examples/entities/polera-basica.json");
const clasica = readJSON("examples/entities/hamburguesa-clasica.json");

test("sin elección se usan los defaults del comportamiento", () => {
  const v = resolve(polera, ropa, {});
  assert.equal(v.precio, 9990);
  assert.equal(v.titulo, "Polera básica blanca");
});

test("el override con más condiciones gana", () => {
  const e = structuredClone(polera);
  e.overrides.push({ when: { talla: "S" }, values: { stock: 20 } });
  const v = resolve(e, ropa, { color: ["negro"], talla: ["S"] });
  assert.equal(v.stock, 0);
  assert.equal(v.titulo, "Polera básica negra");
});

test("con empate gana el que está más abajo en la lista", () => {
  const e = structuredClone(polera);
  e.overrides.push({ when: { talla: "M" }, values: { titulo: "A" } });
  e.overrides.push({ when: { color: "blanco" }, values: { titulo: "B" } });
  assert.equal(resolve(e, ropa, { color: ["blanco"], talla: ["M"] }).titulo, "B");
});

test("solo compiten las claves compartidas", () => {
  const v = resolve(polera, ropa, { color: ["negro"], talla: ["XL"] });
  assert.equal(v.precio, 10990);
  assert.equal(v.sku, "POL-BAS-NEG");
});

test("override combina objetos clave a clave", () => {
  const v = resolve(polera, ropa, { talla: ["XL"] });
  assert.deepEqual(v.ficha, { material: "100% algodón", gramaje: "180 g/m²", largo: "76 cm" });
});

test("multiplicar va antes de sumar y las sumas se acumulan", () => {
  const v = resolve(clasica, hamburguesa, { tamano: ["doble"], extras: ["tocino", "queso"] });
  assert.equal(v.precio, 12565);
  assert.equal(v.calorias, 1395);
  assert.equal(v.titulo, "Hamburguesa clásica doble");
});

test("una opción no disponible no coincide", () => {
  assert.equal(resolve(clasica, hamburguesa, { extras: ["palta"] }).precio, 6990);
});

test("la API entrega selección, personalización y disponibilidad", () => {
  const r = override(polera, ropa, { color: ["negro"], talla: ["S"], empaque: ["regalo"] });
  assert.equal(r.values.stock, 0);
  assert.equal(r.soldOut, true);
  assert.equal(r.complete, true);
  assert.deepEqual(r.customization, { empaque: ["regalo"] });
});

test("la variación queda incompleta si faltan opciones y no es inválida", () => {
  const r = override(polera, ropa, { talla: ["XXL"] });
  assert.equal(r.complete, false);
  assert.deepEqual(r.incomplete, ["talla"]);
});

test("más opciones que max lanza error", () => {
  assert.throws(() => override(polera, ropa, { color: ["negro", "rojo"] }), RangeError);
});

test("la entidad debe apuntar al comportamiento recibido", () => {
  assert.throws(() => override(polera, hamburguesa), /comportamiento/);
});

test("no muta los documentos de entrada", () => {
  const copy = structuredClone(polera);
  override(polera, ropa, { color: ["negro"] });
  assert.deepEqual(polera, copy);
});

test("trace explica cómo se obtuvo cada valor", () => {
  const e = structuredClone(polera);
  const r = override(e, ropa, { color: ["negro"], talla: ["XX"] });
  const sel = r.trace.filter((t: any) => t.step === "selection") as any[];
  assert.equal(sel.length, ropa.dimensions.length);
  assert.equal(sel.find((t) => t.dimension === "color").source, "picked");
  assert.deepEqual(sel.find((t) => t.dimension === "talla").discarded, [{ value: "XX", reason: "unknown" }]);
  assert.equal(r.trace.find((t: any) => t.step === "defaults")!.step, "defaults");
  const ov = r.trace.filter((t: any) => t.key === "titulo") as any[];
  assert.equal(ov.at(-1).to, "Polera básica negra");
});

test("OVERRIDE_TRACE apaga el trace (globalThis y process.env)", () => {
  const g = globalThis as any;
  try {
    g.OVERRIDE_TRACE = false;
    assert.deepEqual(override(polera, ropa, {}).trace, []);
    delete g.OVERRIDE_TRACE;
    process.env.OVERRIDE_TRACE = "0";
    const r = override(polera, ropa, { color: ["negro"] });
    assert.deepEqual(r.trace, []);
    assert.equal(r.values.titulo, "Polera básica negra");
  } finally {
    delete g.OVERRIDE_TRACE;
    delete process.env.OVERRIDE_TRACE;
  }
  assert.ok(override(polera, ropa, {}).trace.length > 0);
});

test("dimensión locale: es-CL hace match con es y con es-CL", () => {
  const b: any = {
    kind: "override/behavior", id: "i18n",
    dimensions: [{ key: "idioma", behavior: "override", type: "locale", min: 1, max: 1, default: ["es"],
      options: [{ value: "es" }, { value: "en" }, { value: "pt-BR", available: false }] }],
  };
  const e: any = {
    kind: "override/entity", id: "x", behavior: "i18n", defaults: { t: "?" },
    overrides: [
      { when: { idioma: "es" }, values: { t: "hola" } },
      { when: { idioma: "en" }, values: { t: "hi" } },
    ],
  };
  const r = override(e, b, { idioma: ["es-CL"] });
  assert.equal(r.values.t, "hola");
  assert.deepEqual(r.selection.idioma, ["es-CL"]);
  assert.equal(override(e, b, { idioma: ["en-US"] }).values.t, "hi");
  e.overrides.push({ when: { idioma: "es-MX" }, values: { t: "qué onda" } });
  assert.equal(override(e, b, { idioma: ["es-CL"] }).values.t, "hola");
  assert.equal(override(e, b, { idioma: ["es-MX"] }).values.t, "qué onda");
  assert.equal(override(e, b, { idioma: ["fr"] }).complete, false);
  assert.equal((override(e, b, { idioma: ["pt-BR"] }).trace[0] as any).discarded[0].reason, "unavailable");
  delete b.dimensions[0].type;
  assert.equal(override(e, b, { idioma: ["es-CL"] }).complete, false);
});

test("un type sin matcher lanza error", () => {
  const b: any = {
    kind: "override/behavior", id: "m",
    dimensions: [{ key: "sku", behavior: "override", type: "prefijo", min: 1, max: 1, options: [{ value: "POL" }] }],
  };
  const e: any = { kind: "override/entity", id: "x", behavior: "m", defaults: {} };
  assert.throws(() => override(e, b, { sku: ["POL"] }), /prefijo/);
});

test("type como función es un matcher propio", () => {
  const b: any = {
    kind: "override/behavior", id: "m",
    dimensions: [{ key: "sku", behavior: "override", min: 1, max: 1, options: [{ value: "POL" }],
      type: (p: string, v: string) => v.startsWith(p) }],
  };
  const e: any = {
    kind: "override/entity", id: "x", behavior: "m", defaults: { t: "?" },
    overrides: [{ when: { sku: "POL" }, values: { t: "polera" } }],
  };
  assert.equal(override(e, b, { sku: ["POL-NEG"] }).values.t, "polera");
});

test("matchers PlainDate y PlainDateTime", async () => {
  const { PlainDate: d, PlainDateTime: dt } = await import("../src/matchers.ts");
  const check = (m: any, yes: [string, string][], no: [string, string][]) => {
    for (const [p, v] of yes) assert.equal(m(p, v), true, `${p} · ${v}`);
    for (const [p, v] of no) assert.equal(m(p, v), false, `${p} · ${v}`);
  };
  check(d, [
    ["2026", "2026-12-18"], ["2026-12", "2026-12-18T10:30:00"], ["2026-12-18", "2026-12-18 08:00"],
    ["2026-12-18", "2026-12-18T23:30:00-03:00[America/Santiago]"],
    ["2026-12-01..2026-12-31", "2026-12-18T10:00:00"], ["2026-12-01T23:00..2026-12-31", "2026-12-01"],
    [">2026-12-18", "2026-12-19"], [">=2026-12-18", "2026-12-18T00:00"], ["<2026-12-18", "2026-12-17T23:59:59"], ["<=2026-12-18", "2026-12-18T23:59:59"],
  ], [
    ["2026-11", "2026-12-18"], ["2026-12-18", "2026-12-19T01:00:00+09:00[Asia/Tokyo]".replace("19", "17")],
    [">2026-12-18", "2026-12-18T23:00"], ["<=2026-12-18", "2026-12-19"],
    ["2026-12-18", "2026-12-18T10:00Z"], ["2026-02-30", "2026-02-28"], ["2026-12-18", "no es fecha"], [">basura", "2026-12-18"],
  ]);
  check(dt, [
    ["2026-12", "2026-12-18T10:30:00"], ["2026-12-18", "2026-12-18 08:00"],
    ["2026-12-18T10:30", "2026-12-18T10:30:00"], ["2026-12-18T10:30", "2026-12-18T10:30:00-03:00[America/Santiago]"],
    ["2026-12-18T09:00..2026-12-18T11:00", "2026-12-18T10:00"], ["2026-12-01..2026-12-31", "2026-12-18T10:00:00"],
    [">2026-12-18T10:00", "2026-12-18T10:00:01"], [">=2026-12-18T10:00", "2026-12-18T10:00:00"],
    ["<2026-12-18T10:00", "2026-12-18"], ["<=2026-12-18", "2026-12-18T23:59:59"], [">=2026-12-18T00:00", "2026-12-18"],
  ], [
    [">2026-12-18T10:00", "2026-12-18T10:00:00"], ["2026-12-18T09:00..2026-12-18T11:00", "2026-12-18T12:00"],
    [">2026-12-18", "2026-12-18T23:00"], ["2026-12-18T10:30", "2026-12-18T10:31"],
    ["2026-12-18T10:30", "2026-12-18T10:30:00Z"], ["2026-12-18T25:00", "2026-12-18T10:00"], ["2026-12-18", "2026-12-18T24:00"],
  ]);
  const b: any = { kind: "override/behavior", id: "f", dimensions: [{ key: "fecha", behavior: "override", type: "PlainDateTime", min: 1, max: 1, options: [{ value: "2026" }] }] };
  const e: any = { kind: "override/entity", id: "x", behavior: "f", defaults: { t: "?" }, overrides: [{ when: { fecha: "2026-12" }, values: { t: "navidad" } }] };
  assert.equal(override(e, b, { fecha: ["2026-12-18T10:00:00"] }).values.t, "navidad");
});

test("matcher ZonedDateTime", async () => {
  const { ZonedDateTime: z } = await import("../src/matchers.ts");
  const stgo = "2026-12-18T23:30:00-03:00[America/Santiago]";
  const tokyo = "2026-12-19T01:00:00+09:00[Asia/Tokyo]";
  const yes: [string, string][] = [
    ["2026-12-18", stgo], ["2026-12-19", tokyo], ["2026-12", stgo], ["2026", tokyo],
    ["2026-12-19T02:30:00Z", stgo], [stgo, "2026-12-19T02:30:00Z"],
    ["2026-12-18T23:30", stgo], ["2026-12-18T23:30:00-03:00", stgo],
    ["2026-12-18T00:00:00Z..2026-12-19T00:00:00Z", "2026-12-18T10:00:00-03:00"],
    [">2026-12-19T02:00:00Z", stgo], [">=2026-12-19T02:30:00Z", stgo], ["<2026-12-19T03:00:00Z", stgo],
    ["<=2026-12-18", stgo], [">2026-12-18", tokyo], ["2026-12-18..2026-12-19", tokyo],
  ];
  const no: [string, string][] = [
    ["2026-12-18", tokyo], ["2026-12-19T02:30:00Z", "2026-12-19T02:30:01Z"],
    [">2026-12-19T02:30:00Z", stgo], ["<2026-12-19T02:30:00Z", stgo], [">2026-12-18", stgo],
    ["2026-12-18T23:31", stgo],
    ["2026-12-18", "2026-12-18T23:30:00"], ["2026-12-18", "2026-12-18"], ["2026-12-18", "no es fecha"],
    ["2026-12-18T10:00+25:00", stgo], [">basura", stgo],
  ];
  for (const [p, v] of yes) assert.equal(z(p, v), true, `${p} · ${v}`);
  for (const [p, v] of no) assert.equal(z(p, v), false, `${p} · ${v}`);
});

test("matchers PlainYearMonth y PlainMonthDay", async () => {
  const { PlainYearMonth: ym, PlainMonthDay: md } = await import("../src/matchers.ts");
  const check = (m: any, yes: [string, string][], no: [string, string][]) => {
    for (const [p, v] of yes) assert.equal(m(p, v), true, `${p} · ${v}`);
    for (const [p, v] of no) assert.equal(m(p, v), false, `${p} · ${v}`);
  };
  check(ym, [
    ["2026", "2026-12"], ["2026-12", "2026-12"], ["2026-12", "2026-12-18T10:00:00"],
    ["2026-01..2026-06", "2026-03"], ["2026-01..2026-06", "2026-06"], ["2025-11..2026-02", "2026-01"],
    [">2026-11", "2026-12"], [">=2026-12", "2026-12"], ["<2027-01", "2026-12"], ["<=2026-12", "2026-12-31"],
  ], [
    ["2026", "2027-01"], ["2026-11", "2026-12"], ["2026-01..2026-06", "2026-07"], [">2026-12", "2026-12"],
    ["2026-13", "2026-12"], ["2026-12", "2026-13"], ["2026-12", "no es fecha"], ["2026-12", "2026-12-18T10:00Z"],
  ]);
  check(md, [
    ["12", "12-18"], ["12-18", "--12-18"], ["--12-18", "12-18"], ["12-18", "2026-12-18T10:00:00"],
    ["02-29", "02-29"], ["12-01..12-31", "12-18"], ["12-20..01-05", "12-25"], ["12-20..01-05", "01-03"],
    [">12-17", "12-18"], [">=12-18", "12-18"], ["<12-19", "12-18"], ["<=12-18", "--12-18"],
  ], [
    ["11", "12-18"], ["12-19", "12-18"], ["12-20..01-05", "06-15"], ["12-01..12-15", "12-18"],
    [">12-18", "12-18"], ["02-30", "02-28"], ["12-18", "13-01"], ["12-18", "no es fecha"],
  ]);
});

test("fechas con mes inválido no lanzan", async () => {
  const { PlainDate: d, ZonedDateTime: z } = await import("../src/matchers.ts");
  assert.equal(d("2026-12-18", "2026-13-01"), false);
  assert.equal(z("2026-12-18", "2026-13-01T10:00:00Z"), false);
});

test("matcher PlainTime", async () => {
  const { PlainTime: t } = await import("../src/matchers.ts");
  const yes: [string, string][] = [
    ["10", "10:30"], ["10:30", "10:30:00"], ["10:30", "T10:30"], ["10:30:15.5", "10:30:15.500"],
    ["10:30", "2026-12-18T10:30:00-03:00[America/Santiago]"],
    ["09:00..17:00", "12:00"], ["09:00..17:00", "17:00"], ["22:00..06:00", "23:30"], ["22:00..06:00", "05:59"],
    [">10:00", "10:00:01"], [">=10:00", "10:00"], ["<12:00", "11:59:59"], ["<=12:00", "12:00:00"],
  ];
  const no: [string, string][] = [
    ["11", "10:30"], ["10:30", "10:31"], ["09:00..17:00", "17:00:01"], ["22:00..06:00", "12:00"],
    [">10:00", "10:00"], ["24:00", "10:00"], ["10:00", "25:00"], ["10:00", "2026-12-18"],
    ["10:30", "2026-12-18T10:30:00Z"], ["10:00", "no es hora"], [">basura", "10:00"],
  ];
  for (const [p, v] of yes) assert.equal(t(p, v), true, `${p} · ${v}`);
  for (const [p, v] of no) assert.equal(t(p, v), false, `${p} · ${v}`);
});

test("matcher PlainZoned: extrae la zona del value y la compara", async () => {
  const { PlainZoned: z } = await import("../src/matchers.ts");
  const stgo = "2026-12-18T23:30:00-03:00[America/Santiago]";
  const yes: [string, string][] = [
    ["America/Santiago", stgo], ["america/santiago", stgo], ["America/Santiago", "America/Santiago"],
    ["-03:00", stgo], ["-03:00", "2026-12-18T10:00:00-03:00"], ["-0300", "2026-12-18T10:00:00-03:00"], ["-03", "-03:00"],
    ["Z", "2026-12-18T10:00:00Z"], ["+00:00", "2026-12-18T10:00:00Z"], ["UTC", "2026-12-18T10:00:00Z[UTC]"], ["UTC", "2026-12-18T10:00:00Z"], ["utc", "2026-12-18T10:00:00+00:00"], ["UTC", "UTC"], ["Z", "UTC"], ["+00:00", "utc"],
    ["Asia/Tokyo", "2026-12-19T11:30:00+09:00[Asia/Tokyo]"], ["+09:00", "2026-12-19T11:30:00+09:00[Asia/Tokyo]"],
  ];
  const no: [string, string][] = [
    ["America/Santiago", "2026-12-18T23:30:00-03:00"], // el offset no basta para una zona IANA
    ["America/Santiago", "2026-12-18T23:30:00-03:00[America/Sao_Paulo]"], ["America/Santiago", "Asia/Tokyo"],
    ["-03:00", "2026-12-19T02:30:00Z"], ["-04:00", stgo], ["Z", stgo],
    ["America/Santiago", "2026-12-18T23:30:00"], ["America/Santiago", "2026-12-18"], ["-03:00", "no es zona"], ["UTC", stgo], ["UTC", "2026-12-18T10:00:00"],
    ["Mars/Olympus", "2026-12-18T10:00:00-03:00[Mars/Olympus]"], ["no es zona", stgo], ["-25:00", "2026-12-18T10:00:00-25:00"],
  ];
  for (const [p, v] of yes) assert.equal(z(p, v), true, `${p} · ${v}`);
  for (const [p, v] of no) assert.equal(z(p, v), false, `${p} · ${v}`);
});

// Valores con tipo propio de la app y operaciones custom.
const dinero = (value: number, currency = "CLP") => ({ $type: "currency", currency, value });
const money: any = {
  kind: "override/entity", id: "m", behavior: "mb",
  defaults: { precio: dinero(50000) },
  overrides: [
    { when: { talla: "L" }, values: { precio: dinero(5000) } },
    { when: { color: "rojo" }, values: { precio: 2 } },
  ],
};
const mb: any = {
  kind: "override/behavior", id: "mb",
  dimensions: [
    { key: "talla", behavior: "sum", min: 1, max: 1, options: [{ value: "L" }] },
    { key: "color", behavior: "multiply", min: 0, max: 1, options: [{ value: "rojo" }] },
  ],
};
test("objeto con sum y sin reducer: se combina como override, no se suma", () => {
  const r = override(money, mb, { talla: ["L"] });
  assert.deepEqual(r.values.precio, dinero(5000));
});

test("behavior como función: reducer propio de la dimensión", () => {
  const b: any = {
    kind: "override/behavior", id: "mb",
    dimensions: [{
      key: "talla", min: 1, max: 1, options: [{ value: "L" }],
      behavior: (a: any, b: any) => ({ ...a, value: a.value + b.value }),
    }],
  };
  const e: any = {
    kind: "override/entity", id: "m", behavior: "mb",
    defaults: { precio: { currency: { currency: "CLT", value: 50000 } }.currency, titulo: "x" },
    overrides: [{ when: { talla: "L" }, values: { precio: { value: 5000 } } }],
  };
  const r = override(e, b, { talla: ["L"] });
  assert.deepEqual(r.values.precio, { currency: "CLT", value: 55000 });
  assert.equal(r.trace.some((t) => t.step === "reducer"), true);
});

test("override.behaviors: se comportan como el nombre y se pueden componer", () => {
  assert.equal(override.behaviors.sum(2, 3), 5);
  assert.deepEqual(override.behaviors.override({ a: 1 }, { b: 2 }), { a: 1, b: 2 });
  const b: any = {
    kind: "override/behavior", id: "mb",
    dimensions: [{ key: "talla", min: 1, max: 1, options: [{ value: "L" }], behavior: override.behaviors.sum }],
  };
  const e: any = {
    kind: "override/entity", id: "m", behavior: "mb",
    defaults: { precio: 10 }, overrides: [{ when: { talla: "L" }, values: { precio: 5 } }],
  };
  const r = override(e, b, { talla: ["L"] });
  assert.equal(r.values.precio, 15);
  assert.equal(r.trace.some((t) => t.step === "sum"), true);
  // composición dentro de un reducer propio
  b.dimensions[0].behavior = (a: any, x: any) => ({ ...a, value: override.behaviors.sum(a.value, x.value) });
  e.defaults.precio = { value: 10 }; e.overrides[0].values.precio = { value: 5 };
  assert.deepEqual(override(e, b, { talla: ["L"] }).values.precio, { value: 15 });
});

test("override.matchers: son los matchers por nombre y sirven como type", () => {
  assert.equal(override.matchers.literal("a", "a"), true);
  assert.equal(override.matchers.locale("es", "es-CL"), true);
  const b: any = { kind: "override/behavior", id: "lb", dimensions: [{ key: "idioma", behavior: "override", type: override.matchers.locale, min: 1, max: 1, options: [{ value: "es" }] }] };
  const e: any = { kind: "override/entity", id: "l", behavior: "lb", defaults: { t: "hola" }, overrides: [{ when: { idioma: "es" }, values: { t: "ok" } }] };
  assert.equal(override(e, b, { idioma: ["es-CL"] }).values.t, "ok");
});

// Operaciones declaradas en el valor ({ "override": 90 }).
const burger = {
  kind: "override/entity", id: "hamburguesa", behavior: "menu",
  defaults: { name: "hamburguesa simple", price: 100 },
  overrides: [
    { when: { extras: "tocino" }, values: { price: 30, name: "hamburguesa simple + tocino" } },
    { when: { salsa: "x" }, values: { price: { override: 90 } } },
  ],
};
const menu: any = {
  kind: "override/behavior", id: "menu",
  dimensions: [
    { key: "extras", behavior: "sum", min: 0, max: 1, options: [{ value: "tocino" }] },
    { key: "salsa", behavior: "customize", min: 0, max: 1, options: [{ value: "x" }] },
  ],
};

test("operación declarada: simple, +tocino y +tocino con salsa X fija el precio", () => {
  assert.equal(resolve(burger, menu, {}).price, 100);
  assert.equal(resolve(burger, menu, { extras: ["tocino"] }).price, 130);
  assert.equal(resolve(burger, menu, { extras: ["tocino"], salsa: ["x"] }).price, 90);
  assert.equal(resolve(burger, menu, { salsa: ["x"] }).price, 90);
});

test("operación declarada: otras operaciones y trace", () => {
  const e: any = structuredClone(burger);
  e.overrides[1].values.price = { sum: 5 };
  const r = override(e, menu, { extras: ["tocino"], salsa: ["x"] });
  assert.equal(r.values.price, 135);
  assert.ok(r.trace.some((t: any) => t.inline && t.step === "sum"));
});

test("operación declarada: se escapa envolviendo el literal", () => {
  const e: any = structuredClone(burger);
  e.defaults.meta = { a: 1 };
  e.overrides[1].values = { meta: { replace: { sum: 1 } } };
  assert.deepEqual(resolve(e, menu, { salsa: ["x"] }).meta, { sum: 1 });
});
