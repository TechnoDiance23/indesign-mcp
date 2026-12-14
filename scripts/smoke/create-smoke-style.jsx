// Optional helper for the real-InDesign smoke test (scripts/smoke-test.mjs).
//
// To include the paragraph-style creation step, copy this file into the folder
// set as INDESIGN_TRUSTED_SCRIPT_DIR and run:
//   npm run smoke -- --style-script create-smoke-style.jsx
// Passing that option is your approval to run it through
// indesign_run_trusted_script. It changes only the smoke test's own unsaved
// document: it refuses to run unless the active document is unsaved and has a
// text frame starting with "InDesign MCP smoke test". It then creates, if
// missing, the paragraph style group "MCP Smoke" with the style
// "Smoke Heading". ExtendScript (ES3) only.
(function () {
  var marker = 'InDesign MCP smoke test';
  if (app.documents.length === 0) throw new Error('No document is open; nothing was changed.');
  var doc = app.activeDocument;
  if (doc.saved) throw new Error('The active document is a saved file, not the smoke test document; nothing was changed.');
  var found = false;
  for (var i = 0; i < doc.textFrames.length; i++) {
    if (String(doc.textFrames.item(i).contents).indexOf(marker) === 0) {
      found = true;
      break;
    }
  }
  if (!found) throw new Error('The active document is not the smoke test document; nothing was changed.');
  var group = doc.paragraphStyleGroups.itemByName('MCP Smoke');
  if (!group.isValid) group = doc.paragraphStyleGroups.add({name: 'MCP Smoke'});
  var style = group.paragraphStyles.itemByName('Smoke Heading');
  if (!style.isValid) group.paragraphStyles.add({name: 'Smoke Heading', pointSize: 18});
})();
