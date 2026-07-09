'use strict';

const fs = require('node:fs');
const path = require('node:path');

const packageFile = path.resolve(__dirname, '..', 'package.json');
const surfaceContractFile = path.resolve(__dirname, '..', 'sample-only-surface-contract.json');

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function immutableRuntimeContract() {
  const packageJson = readJson(packageFile);
  const marker = packageJson && packageJson.quchuangRuntimeArtifact;
  if (!marker || marker.schemaVersion !== 1) return null;
  const contract = {
    schemaVersion: marker.schemaVersion,
    artifactKind: String(marker.artifactKind || ''),
    buildChannel: String(marker.buildChannel || ''),
    productMode: String(marker.productMode || '')
  };
  if (contract.artifactKind !== 'server_runtime_sample_only'
    || contract.buildChannel !== 'production_sample_only'
    || contract.productMode !== 'sample_only') {
    return Object.freeze({ ...contract, valid: false });
  }
  const surface = readJson(surfaceContractFile);
  const valid = Boolean(surface
    && surface.schemaVersion === 1
    && surface.buildChannel === contract.buildChannel
    && surface.productMode === contract.productMode);
  return Object.freeze({ ...contract, valid });
}

const immutableContract = immutableRuntimeContract();

function isImmutableSampleOnlyArtifact() {
  return Boolean(immutableContract
    && immutableContract.valid === true
    && immutableContract.artifactKind === 'server_runtime_sample_only');
}

function isSampleOnlyBuild() {
  return isImmutableSampleOnlyArtifact()
    || process.env.BUILD_CHANNEL === 'production_sample_only';
}

module.exports = {
  immutableContract,
  isImmutableSampleOnlyArtifact,
  isSampleOnlyBuild
};
