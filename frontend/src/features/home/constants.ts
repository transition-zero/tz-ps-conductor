export const SHOWN_RUNS = 4;

/**
 * How many runs Recent runs reads. More are read than are drawn, because a run left by a
 * deleted network is left out and the next run takes its place. The server cannot leave
 * those runs out itself, so this margin is what makes the replacement possible.
 */
export const READ_RUNS = 100;
