#!/usr/bin/env node
// Prints an in-toto statement (SLSA provenance v1 predicate) for files built in Azure Pipelines.
//   node provenance-statement.mjs FILE [FILE ...] > statement.json
// It reads only the predefined pipeline variables, so it records which build, pipeline, repository
// and commit produced each file. Signing it with cosign is what makes it a receipt.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';

export const BUILD_TYPE = 'https://github.com/frankTurtle/rollcage/azure/provenance/v1';

export function statement(files, env) {
  if (files.length === 0) throw new Error('usage: provenance-statement.mjs FILE [FILE ...]');
  const need = (name) => {
    const value = env[name];
    if (!value) throw new Error(`${name} is not set; run this inside Azure Pipelines`);
    return value;
  };
  const collection = need('SYSTEM_COLLECTIONURI').replace(/\/?$/, '/');
  const project = encodeURIComponent(need('SYSTEM_TEAMPROJECT'));
  const repository = need('BUILD_REPOSITORY_URI');
  const ref = need('BUILD_SOURCEBRANCH');
  return {
    _type: 'https://in-toto.io/Statement/v1',
    subject: files.map((f) => ({
      name: basename(f),
      digest: { sha256: createHash('sha256').update(readFileSync(f)).digest('hex') },
    })),
    predicateType: 'https://slsa.dev/provenance/v1',
    predicate: {
      buildDefinition: {
        buildType: BUILD_TYPE,
        externalParameters: {
          repository,
          ref,
          pipeline: need('SYSTEM_DEFINITIONNAME'),
          reason: need('BUILD_REASON'),
        },
        resolvedDependencies: [
          { uri: `git+${repository}@${ref}`, digest: { gitCommit: need('BUILD_SOURCEVERSION') } },
        ],
      },
      runDetails: {
        builder: {
          id: `${collection}${project}/_build?definitionId=${need('SYSTEM_DEFINITIONID')}`,
        },
        metadata: {
          invocationId: `${collection}${project}/_build/results?buildId=${need('BUILD_BUILDID')}`,
        },
      },
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.stdout.write(
      `${JSON.stringify(statement(process.argv.slice(2), process.env), null, 2)}\n`,
    );
  } catch (e) {
    console.error(`error: ${e.message}`);
    process.exit(2);
  }
}
