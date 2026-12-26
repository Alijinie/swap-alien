import { Keypair } from '@solana/web3.js';

const keypair = Keypair.generate();
const secretBase64 = Buffer.from(keypair.secretKey).toString('base64');

console.log('Generated wSOL payout delegate keypair');
console.log('');
console.log('Delegate public key (DELEGATE_PUBKEY var):');
console.log(keypair.publicKey.toBase58());
console.log('');
console.log('Delegate secret key (set as worker secret DELEGATE_SECRET_KEY):');
console.log(secretBase64);
console.log('');
console.log('Next steps:');
console.log('1. cd worker && npx wrangler secret put DELEGATE_SECRET_KEY');
console.log('   Paste the base64 value above when prompted.');
console.log('2. Set DELEGATE_PUBKEY in worker/wrangler.toml [vars] to the public key above.');
console.log('3. Open the mini app inside Alien, open Admin, wrap SOL into the treasury wSOL account,');
console.log('   fund the delegate with ~0.05 SOL (rent is recycled on unwrap), and approve the delegate allowance.');
console.log('');
console.log('Never commit or share the secret key. Anyone with it can spend your approved wSOL allowance.');
