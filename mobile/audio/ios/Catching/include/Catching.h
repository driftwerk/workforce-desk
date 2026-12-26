#import <AVFAudio/AVFAudio.h>

NS_ASSUME_NONNULL_BEGIN

// iOS can stop an engine between a look at whether it runs and what is then
// asked of it, and AVFAudio throws at that. Swift can't catch it, and the app
// would end. Each of these gives what was thrown, or nil.

NSException *_Nullable DeskPlay(AVAudioPlayerNode *player);

NSException *_Nullable DeskConnect(AVAudioEngine *engine, AVAudioNode *from, AVAudioNode *to,
                                   AVAudioFormat *format);

/// Gives why in `error` where nothing is thrown.
NSException *_Nullable DeskStart(AVAudioEngine *engine, NSError *_Nullable *_Nonnull error);

NS_ASSUME_NONNULL_END
