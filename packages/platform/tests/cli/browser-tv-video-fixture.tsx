import { Video } from '@solid-multiplatform/video/scene';
export default function TVVideo() {
  return (
    <view width={1920} height={1080} color={0xff0000ff}>
      <Video
        src="./green.webm"
        autoplay
        x={200}
        y={120}
        width={640}
        height={360}
        onPlayer={(player) => void player.setMuted(true)}
      />
    </view>
  );
}
