// No @actions/core: the package was dropped with the old tooling, and a failed import made
// this check fail on every run. A JavaScript action fails when the process exits non-zero.
import appPackage from '../../../package.json' with { type: 'json' };

const illegalVersionSymbol = ['~', '^', '>', '<'];

function containsIllegalChar(input) {
  return illegalVersionSymbol.some(symbol => input.includes(symbol));
}

try {
  const dependencies = appPackage.dependencies ?? {};
  const devDependencies = appPackage.devDependencies ?? {};

  const allPackages = [...Object.entries(dependencies), ...Object.entries(devDependencies)];

  const illegalPackages = allPackages
    .filter(([_pkg, version]) => containsIllegalChar(version))
    .map(([pkg, version]) => ({ package: pkg, version }));

  if (illegalPackages.length > 0) {
    console.log(`::error::There are packages with non-exact versions defined. This presents a security risk.
${JSON.stringify(illegalPackages, null, 2)}`);
    process.exit(1);
  }
  console.log(`All ${allPackages.length} dependency versions are exact.`);
} catch (error) {
  console.log(`::error::${error.message}`);
  process.exit(1);
}
