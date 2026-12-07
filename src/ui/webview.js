// @ts-check
'use strict';

const vscode = require('vscode');
const crypto = require('crypto');

/**
 * Page HTML d'un webview avec CSP stricte (scripts locaux signés par nonce).
 * @param {vscode.Webview} webview @param {vscode.Uri} extUri
 * @param {{ title: string, css: string[], js: string[], body: string }} o
 */
function webviewHtml(webview, extUri, o) {
  const nonce = crypto.randomBytes(16).toString('base64');
  const media = (/** @type {string} */ f) => webview.asWebviewUri(vscode.Uri.joinPath(extUri, 'media', f)).toString();
  return `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} data:; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; font-src ${webview.cspSource};">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${o.title}</title>
${o.css.map(c => `<link rel="stylesheet" href="${media(c)}">`).join('\n')}
</head>
<body>
${o.body}
${o.js.map(j => `<script nonce="${nonce}" src="${media(j)}"></script>`).join('\n')}
</body>
</html>`;
}

module.exports = { webviewHtml };
