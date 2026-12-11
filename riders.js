'use strict';
// Liste des pilotes : lecture de fichiers CSV, détection des doublons, import et retrait.
const { norm } = require('./rules');

const MAX_ROWS = 3000;

const compact = (name) => norm(name).replace(/ /g, '');
const sortedKey = (name) => norm(name).split(' ').sort().join(' ');

// Vrai si les deux textes diffèrent d'au plus une lettre (faute de frappe)
function withinOne(a, b) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1);
  if (a.length > b.length) return a.slice(i + 1) === b.slice(i);
  return a.slice(i) === b.slice(i + 1);
}

// Retrouve les noms « presque pareils » : espaces différents (De Veer / Deveer),
// ordre inversé (Pilard Arthur) ou une lettre de différence.
class SimilarIndex {
  constructor() {
    this.byCompact = new Map();
    this.bySorted = new Map();
    this.byLen = new Map();
  }
  add(name) {
    const c = compact(name);
    if (!this.byCompact.has(c)) this.byCompact.set(c, name);
    const s = sortedKey(name);
    if (!this.bySorted.has(s)) this.bySorted.set(s, name);
    if (!this.byLen.has(c.length)) this.byLen.set(c.length, []);
    this.byLen.get(c.length).push({ c, name });
  }
  find(name) {
    const c = compact(name);
    if (this.byCompact.has(c)) return this.byCompact.get(c);
    const s = sortedKey(name);
    if (this.bySorted.has(s)) return this.bySorted.get(s);
    if (c.length >= 8) {
      for (const len of [c.length - 1, c.length, c.length + 1]) {
        for (const entry of this.byLen.get(len) || []) if (withinOne(c, entry.c)) return entry.name;
      }
    }
    return null;
  }
}

// ---------- Lecture du fichier ----------
function detectDelimiter(line) {
  const counts = [';', '\t', ','].map((d) => [d, line.split(d).length - 1]).sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 0 ? counts[0][0] : null;
}

// Lecteur CSV : guillemets, séparateurs ; , tabulation, fins de ligne Windows ou Unix
function parseCsv(text, delim) {
  const records = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  let line = 1;
  let startLine = 1;
  const endRecord = () => {
    row.push(cell);
    if (row.some((c) => c.trim() !== '')) records.push({ line: startLine, cells: row });
    row = [];
    cell = '';
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else inQuotes = false;
      } else {
        if (ch === '\n') line++;
        cell += ch;
      }
    } else if (ch === '"' && cell === '') inQuotes = true;
    else if (delim && ch === delim) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      endRecord();
      line++;
      startLine = line;
    } else cell += ch;
  }
  endRecord();
  return records;
}

// Genre : H / F (ou homme, femme, M, W, male, female…) ; vide ou inconnu = non précisé
function parseGender(value) {
  const n = norm(value);
  if (['h', 'm', 'homme', 'hommes', 'masculin', 'male', 'man', 'men'].includes(n)) return 'M';
  if (['f', 'w', 'femme', 'femmes', 'feminin', 'female', 'woman', 'women'].includes(n)) return 'W';
  return null;
}

// Colonnes reconnues : nom_complet (ou nom, name, pilote…), ou prenom + nom ; facultatif : genre
function parseRiderFile(text) {
  const clean = String(text).replace(/^﻿/, '');
  const firstLine = clean.split(/\r\n|\n|\r/).find((l) => l.trim()) || '';
  const records = parseCsv(clean, detectDelimiter(firstLine));
  const head = records[0] ? records[0].cells.map((c) => compact(c)) : [];
  const find = (names) => head.findIndex((h) => names.includes(h));
  let firstCol = find(['prenom', 'firstname', 'first']);
  let lastCol = find(['nomdefamille', 'lastname', 'surname', 'familyname']);
  let nameCol = find(['nomcomplet', 'fullname', 'name', 'pilote', 'rider', 'nom']);
  let genderCol = find(['genre', 'sexe', 'gender', 'sex']);
  if (firstCol >= 0) {
    if (lastCol < 0) lastCol = head.indexOf('nom');
    if (lastCol >= 0) nameCol = -1;
    else firstCol = -1;
  }
  const hasHeader = nameCol >= 0 || (firstCol >= 0 && lastCol >= 0);
  if (!hasHeader) {
    nameCol = 0;
    firstCol = lastCol = genderCol = -1;
  }
  const body = hasHeader ? records.slice(1) : records;
  const rows = body.map((r) => ({
    line: r.line,
    raw: nameCol >= 0 ? r.cells[nameCol] : `${r.cells[firstCol] || ''} ${r.cells[lastCol] || ''}`,
    gender: genderCol >= 0 ? parseGender(r.cells[genderCol]) : null,
  }));
  return { rows, hasHeader };
}

// ---------- Noms ----------
// Espaces nettoyés ; les mots tout en majuscules (« Judy BAAUW ») deviennent « Judy Baauw »
function cleanDisplayName(raw) {
  const spaced = String(raw ?? '')
    .replace(/[​-‍﻿]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return spaced
    .split(' ')
    .map((tok) => {
      const letters = tok.replace(/[^\p{L}]/gu, '');
      if (letters.length > 1 && tok === tok.toUpperCase() && tok !== tok.toLowerCase()) {
        return tok.toLowerCase().replace(/(^|[-'’.])(\p{L})/gu, (m, sep, c) => sep + c.toUpperCase());
      }
      return tok;
    })
    .join(' ');
}

// Renvoie le problème trouvé, ou null si le nom est valide
function validateName(name) {
  if (!name) return 'Nom vide';
  if (name.length > 60) return 'Nom trop long (60 caractères maximum)';
  if (!/^[\p{L}][\p{L}\p{M} '.’-]*$/u.test(name)) return 'Caractères inhabituels (seulement lettres, espaces, tirets et apostrophes)';
  return null;
}

// ---------- Analyse d'un fichier avant import ----------
// mode « add » : statuts new, exists, duplicate, similar, invalid
// mode « remove » : statuts found, similar, missing, duplicate, invalid
function analyze(text, roster, mode) {
  const { rows } = parseRiderFile(text);
  if (rows.length > MAX_ROWS) throw new RangeError(`Fichier trop long (${MAX_ROWS} lignes maximum).`);
  const byKey = new Map(roster.map((r) => [norm(r.name), r]));
  const index = new SimilarIndex();
  for (const r of roster) index.add(r.name);
  const inFile = new Set();
  const items = [];
  let casingFixed = 0;
  for (const row of rows) {
    const name = cleanDisplayName(row.raw);
    const problem = validateName(name);
    if (problem) {
      items.push({ line: row.line, raw: String(row.raw ?? '').trim().slice(0, 80), status: 'invalid', reason: problem });
      continue;
    }
    if (name !== String(row.raw).replace(/\s+/g, ' ').trim()) casingFixed++;
    const key = norm(name);
    if (inFile.has(key)) {
      items.push({ line: row.line, name, key, status: 'duplicate' });
      continue;
    }
    inFile.add(key);
    const existing = byKey.get(key);
    const base = { line: row.line, name, key, gender: row.gender };
    if (mode === 'add') {
      if (existing) {
        items.push({ ...base, name: existing.name, status: 'exists', genderUpdate: Boolean(row.gender && !existing.gender) });
      } else {
        const like = index.find(name);
        items.push(like ? { ...base, status: 'similar', like } : { ...base, status: 'new' });
        if (!like) index.add(name);
      }
    } else if (existing) {
      items.push({ ...base, name: existing.name, status: 'found', id: existing.id });
    } else {
      const like = index.find(name);
      items.push(like ? { ...base, status: 'similar', like } : { ...base, status: 'missing' });
    }
  }
  const summary = {};
  for (const it of items) summary[it.status] = (summary[it.status] || 0) + 1;
  return { mode, items, summary, casingFixed };
}

// Applique une analyse. `accept` : clés (norm) des lignes « similar » que l'admin a cochées.
function apply(roster, analysis, accept, newId) {
  const riders = roster.map((r) => ({ ...r }));
  const byKey = new Map(riders.map((r) => [norm(r.name), r]));
  const result = { added: 0, updated: 0, removed: 0, ignored: 0 };
  const toRemove = new Set();
  for (const it of analysis.items) {
    if (analysis.mode === 'add') {
      if (it.status === 'new' || (it.status === 'similar' && accept.has(it.key))) {
        riders.push({ id: newId(), name: it.name, gender: it.gender || null });
        result.added++;
      } else if (it.status === 'exists' && it.genderUpdate) {
        byKey.get(it.key).gender = it.gender;
        result.updated++;
      } else result.ignored++;
    } else if (it.status === 'found') toRemove.add(it.id);
    else if (it.status === 'similar' && accept.has(it.key)) toRemove.add(byKey.get(norm(it.like)).id);
    else result.ignored++;
  }
  result.removed = toRemove.size;
  return { riders: riders.filter((r) => !toRemove.has(r.id)), result };
}

module.exports = { MAX_ROWS, parseRiderFile, parseGender, cleanDisplayName, validateName, analyze, apply };
