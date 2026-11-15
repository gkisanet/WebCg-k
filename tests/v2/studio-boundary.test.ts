import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, test } from "vitest";

// Prevent the UI regression that prompted this migration: the actual import graph
// from the product entry must never reach retired UI or the example provider.
test("product module graph excludes retired UI and reference data", async () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const seen = new Set<string>();
  async function walk(file: string): Promise<void> {
    if (seen.has(file)) return;
    seen.add(file);
    const content = await readFile(file, "utf8");
    const source = ts.createSourceFile(
      file,
      content,
      ts.ScriptTarget.Latest,
      true,
      file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const imports: string[] = [];
    function visit(node: ts.Node) {
      if (
        ts.isImportDeclaration(node) &&
        ts.isStringLiteral(node.moduleSpecifier)
      ) {
        const c = node.importClause;
        const onlyTypes =
          c?.isTypeOnly ||
          (!c?.name &&
            c?.namedBindings &&
            ts.isNamedImports(c.namedBindings) &&
            c.namedBindings.elements.every((e) => e.isTypeOnly));
        if (!onlyTypes) imports.push(node.moduleSpecifier.text);
      } else if (
        ts.isExportDeclaration(node) &&
        !node.isTypeOnly &&
        node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier)
      )
        imports.push(node.moduleSpecifier.text);
      else if (
        ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword &&
        node.arguments[0] &&
        ts.isStringLiteral(node.arguments[0])
      )
        imports.push(node.arguments[0].text);
      ts.forEachChild(node, visit);
    }
    visit(source);
    for (const spec of imports) {
      // The product's resource archive page is a current route, not the retired source directory.
      expect(spec).not.toMatch(/(?:^|\/)archive\//);
      if (!spec.startsWith(".")) continue;
      const base = fileURLToPath(new URL(spec, `file://${file}`));
      let next: string | undefined;
      for (const ext of ["", ".ts", ".tsx", ".js", "/index.ts"]) {
        try {
          await readFile(base + ext);
          next = base + ext;
          break;
        } catch {
          /* Try next supported module extension. */
        }
      }
      if (!next?.match(/\.[jt]sx?$/)) continue;
      expect(next).not.toMatch(
        /\/archive\/|\/(state|reference-main|model|program-data)\.tsx?$/,
      );
      await walk(next);
    }
  }
  await walk(`${root}apps/studio/src/connected/main.tsx`);
  await walk(
    `${root}apps/studio/src/features/graphic-editor/GraphicWorkbenchSurface.tsx`,
  );
  expect(seen.size).toBeGreaterThan(20);
  expect(await readdir(`${root}apps`)).not.toContain("studio-mockup");
  expect(await readdir(root)).not.toContain("archive");
});
