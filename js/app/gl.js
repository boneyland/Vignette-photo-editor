// The GPU engine instance on the #gl canvas, made when this module loads.
import { $ } from '../core/util.js';
import { store } from '../core/state.js';
import { Engine } from '../gpu/engine.js';
export const FORCE = store.get('force', null); // test hook: '2d' or '8bit'
export const glc = $('#gl');
export const E = Engine(glc, FORCE);
export const GL = E.ok;
