'use strict';

// Runs a real Agent child process against the local server and fixture portal.
// The VM record is supplied by the Agent heartbeat, so no Hyper-V administrator access is required.
process.env.STAGE_B_FIXTURE = '1';
process.env.LOCAL_VM_ASSERT = '1';
require('./automation-stage-a-process.test');
