#import "Catching.h"

NSException *DeskPlay(AVAudioPlayerNode *player) {
  @try {
    [player play];
  } @catch (NSException *thrown) {
    return thrown;
  }
  return nil;
}

NSException *DeskConnect(AVAudioEngine *engine, AVAudioNode *from, AVAudioNode *to,
                         AVAudioFormat *format) {
  @try {
    [engine connect:from to:to format:format];
  } @catch (NSException *thrown) {
    return thrown;
  }
  return nil;
}

NSException *DeskStart(AVAudioEngine *engine, NSError **error) {
  @try {
    [engine prepare];
    [engine startAndReturnError:error];
  } @catch (NSException *thrown) {
    return thrown;
  }
  return nil;
}
