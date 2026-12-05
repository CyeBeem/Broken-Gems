#!/bin/bash
# sheet.sh out.png id id ...  -> each row: waveform (log) + spectrogram (log freq), 2 per row
out=$1; shift; i=0; args=(); fc=""
for id in "$@"; do
  ffmpeg -v error -y -i wav/$id.wav -filter_complex "[0]showwavespic=s=420x90:scale=log:colors=white[w];[0]showspectrumpic=s=420x150:legend=0:fscale=log:scale=log:color=intensity[s];[w][s]vstack,pad=430:250:5:5:color=gray" spec/_$id.png
  args+=(-i spec/_$id.png)
done
n=$#; cols=3; rows=$(( (n+cols-1)/cols ))
layout=""; for ((k=0;k<n;k++)); do c=$((k%cols)); r=$((k/cols)); layout+="$((c*430))_$((r*250))|"; done
inputs=""; for ((k=0;k<n;k++)); do inputs+="[$k]"; done
ffmpeg -v error -y "${args[@]}" -filter_complex "${inputs}xstack=inputs=$n:layout=${layout%|}:fill=black" $out
