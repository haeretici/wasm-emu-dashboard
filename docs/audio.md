# Audio speed

Each core renders samples in emulated time. The page plays them at the device rate: NES 44100 Hz mono, SNES 36000 Hz stereo, Mega Drive 48000 Hz stereo, PlayStation 44100 Hz stereo.

At 100% the page copies the queue straight through. Any other emulation percent uses `js/shared/timeStretch.js` via `js/shared/stretchPlayback.js`. The tempo follows the speed and the pitch stays put. A grain is copied intact; only a few milliseconds at each join are crossfaded. A short queue stops at the samples it has. The stretch buffer keeps the newest samples that fit, so a short or oversized pull cannot throw and mute the audio callback. Unlimited (0%) keeps tempo at 1 and drops whatever the ring cannot hold. Slowing down clears the queue so audio from the faster tempo is not played late.

The rings hold 65536 frames (PlayStation holds 262144). That is enough for one device period at 1000%. Past that, the oldest frames are dropped.
