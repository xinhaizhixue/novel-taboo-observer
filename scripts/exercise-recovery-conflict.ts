import { recoveryFixture } from './recovery-fixture.js';

process.stdout.write(JSON.stringify(await recoveryFixture(),null,2)+'\n');
