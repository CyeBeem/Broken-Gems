Recorded sound build. All sources are CC0 recordings from freesound.org.

Work in a scratch folder (the raw recordings are NOT kept in the repo):
  node <repo>/chrono-chase/tools/sfx-build/dl.mjs <ids...>    -> raw/<id>.mp3 + credits.json (checks CC0 on each page)
  ffmpeg -i raw/<id>.mp3 -ac 1 -ar 44100 -c:a pcm_f32le wav/<id>.wav   (each id)
  node <repo>/chrono-chase/tools/sfx-build/build.mjs [nameRegex]  -> chrono-chase/sfx/*.mp3, js/sfx/samples.js, sfx/CREDITS.txt
The ids and cut points for every sound are in build.mjs (ONE = one-shots, LOOP = loops).
Loops are written twice back to back; samples.js gives the loop region, which sits clear of mp3 padding.
fs.mjs "query" searches CC0 results; rms.mjs / peaks.mjs / sheet.sh help pick cut points without listening.
