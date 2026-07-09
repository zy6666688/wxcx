'use strict';

process.env.STAGE_B_FIXTURE = '1';
process.env.STAGE_RED_FIXTURE = '1';
require('./automation-stage-a-process.test');
