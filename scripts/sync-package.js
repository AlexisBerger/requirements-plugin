#!/usr/bin/env node
// Recopie le schéma des paramètres (src/configSchema.js) dans package.json.
'use strict';
const fs = require('fs');
const path = require('path');
const { SETTINGS } = require('../src/configSchema');

const file = path.join(__dirname, '..', 'package.json');
const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
const props = {};
for (const s of SETTINGS) {
  const p = { type: s.type, default: s.default, markdownDescription: s.md, order: s.order };
  if (s.enum) p.enum = s.enum;
  if (s.enumDescriptions) p.enumDescriptions = s.enumDescriptions;
  if (s.items) p.items = s.items;
  if (s.minimum !== undefined) p.minimum = s.minimum;
  props['specNav.' + s.key] = p;
}
pkg.contributes.configuration.properties = props;
fs.writeFileSync(file, JSON.stringify(pkg, null, 2) + '\n');
console.log(`package.json : ${SETTINGS.length} paramètres synchronisés.`);
