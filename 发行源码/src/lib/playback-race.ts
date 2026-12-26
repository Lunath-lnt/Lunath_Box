/**
 * 播放恢复竞态防护：一次「恢复播放」开始时取一个代次令牌，
 * 期间用户暂停、切歌或重新发起播放都会让旧令牌失效；
 * 迟到的 play() resolve 拿到失效令牌后不得再把状态置回播放中。
 */
export class PlaybackResumeGuard {
  private seq = 0;

  /** 开始一次恢复播放，返回当前代次令牌 */
  begin(): number {
    this.seq += 1;
    return this.seq;
  }

  /** 使当前所有未决令牌失效（暂停 / 切歌 / 关闭播放） */
  invalidate(): void {
    this.seq += 1;
  }

  /** 令牌是否仍然有效（未被后续操作作废） */
  isValid(seq: number): boolean {
    return seq === this.seq;
  }
}
