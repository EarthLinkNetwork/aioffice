#import <React/RCTBridgeModule.h>
#import "Vosk-API.h"

// モデルだけ共有し、録音ごとにデコーダを作り直す。音声はメモリ内のみ。
@interface OfficeStream : NSObject <RCTBridgeModule>
@end
@implementation OfficeStream {
  VoskModel *_model;
  VoskRecognizer *_decoder;
  NSString *_prefix;
}
RCT_EXPORT_MODULE(OfficeStream)
+ (BOOL)requiresMainQueueSetup { return NO; }
- (dispatch_queue_t)methodQueue {
  static dispatch_queue_t queue;
  static dispatch_once_t once;
  dispatch_once(&once, ^{ queue=dispatch_queue_create("OfficeStream.decoder", DISPATCH_QUEUE_SERIAL); });
  return queue;
}
- (BOOL)loadModel {
  if (!_model) {
    vosk_set_log_level(-1);
    NSString *path=[[NSBundle mainBundle] pathForResource:@"vosk-model-small-ja-0.22" ofType:nil];
    if (path) _model=vosk_model_new(path.fileSystemRepresentation);
  }
  return _model!=NULL;
}
- (void)clear {
  if (_decoder) vosk_recognizer_free(_decoder);
  _decoder=NULL;
  _prefix=@"";
}
- (void)dealloc {
  [self clear];
  if (_model) vosk_model_free(_model);
}
RCT_EXPORT_METHOD(warm:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  resolve(@([self loadModel]));
}
RCT_EXPORT_METHOD(feed:(NSString *)audio first:(BOOL)first resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  if (first) {
    [self clear];
    if ([self loadModel]) _decoder=vosk_recognizer_new(_model,16000);
  }
  NSData *pcm=[[NSData alloc] initWithBase64EncodedString:audio options:0];
  if (!_decoder || !pcm.length || pcm.length>960000 || pcm.length%2) {
    reject(@"input",@"音声を準備できませんでした",nil);
    return;
  }
  int done=vosk_recognizer_accept_waveform(_decoder,pcm.bytes,(int)pcm.length);
  if (done<0) { reject(@"decode",@"認識できませんでした",nil);return; }
  const char *json=done?vosk_recognizer_result(_decoder):vosk_recognizer_partial_result(_decoder);
  NSData *data=json?[NSData dataWithBytes:json length:strlen(json)]:nil;
  NSDictionary *obj=data?[NSJSONSerialization JSONObjectWithData:data options:0 error:nil]:nil;
  NSString *text=obj[done?@"text":@"partial"];
  if (![text isKindOfClass:NSString.class]) { reject(@"result",@"結果を取得できませんでした",nil);return; }
  NSString *line=[_prefix stringByAppendingString:[text stringByReplacingOccurrencesOfString:@" " withString:@""]];
  if (done) _prefix=line;
  resolve(line);
}
RCT_EXPORT_METHOD(end:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  [self clear];
  resolve(@YES);
}
@end
