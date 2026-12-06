// Configuration + inference peer for Controller tests; never contacts a provider.
if (process.argv.includes('--version')) console.log('Synthetic Claude 1.2.3');
else await import('./agent-call-test-claude.mjs');
