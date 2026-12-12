//! The deterministic host (docs/js-lowering.md, step 4): the answers ECMA-262 leaves to the host, given by the
//! request rather than read from the machine. The local time zone is the request's offset from UTC
//! ([LocalTime](https://tc39.es/ecma262/#sec-localtime) through Boa's `HostHooks`), the clock is the request's
//! instant (`Date.now` through Boa's `Clock`), and the job queue is Boa's FIFO executor, drained when the script
//! ends ([HostEnqueuePromiseJob](https://tc39.es/ecma262/#sec-hostenqueuepromisejob)).

use std::rc::Rc;

use boa_engine::context::time::FixedClock;
use boa_engine::context::{ContextBuilder, HostHooks};
use boa_engine::module::ModuleLoader;
use boa_engine::{Context, JsResult};

/// What a run is given: the local time zone and the clock.
#[derive(Debug, Clone, Copy, Default)]
pub struct Request {
    /// The local time zone's offset from UTC, in seconds east.
    pub utc_offset: i32,
    /// The clock's instant, in milliseconds since the epoch.
    pub clock: u64,
}

/// The host hooks of a request: Boa's defaults, but for the local time zone.
///
/// The host's system time zone is a fixed offset, and it knows no named time zone but UTC (as ECMA-262 has an
/// implementation without ECMA-402 do):
/// [AvailableNamedTimeZoneIdentifiers](https://tc39.es/ecma262/#sec-availablenamedtimezoneidentifiers) is UTC
/// alone, and [GetNamedTimeZoneEpochNanoseconds](https://tc39.es/ecma262/#sec-getnamedtimezoneepochnanoseconds) and
/// [GetNamedTimeZoneOffsetNanoseconds](https://tc39.es/ecma262/#sec-getnamedtimezoneoffsetnanoseconds) are UTC's,
/// an offset of zero; LocalTime and UTC reach neither, as the system time zone is an offset.
#[derive(Debug, Clone, Copy)]
struct Hooks {
    utc_offset: i32,
}

impl HostHooks for Hooks {
    /// The request's offset, at every instant.
    ///
    /// Answers [LocalTime](https://tc39.es/ecma262/#sec-localtime)'s and
    /// [UTC](https://tc39.es/ecma262/#sec-utc-t)'s time zone offsets for a host whose
    /// [SystemTimeZoneIdentifier](https://tc39.es/ecma262/#sec-systemtimezoneidentifier) is a fixed offset.
    fn local_timezone_offset_seconds(&self, _unix_time_seconds: i64) -> i32 {
        self.utc_offset
    }
}

/// A context (a realm with Boa's intrinsics) for `request`.
///
/// # Errors
///
/// Boa's, if the realm cannot be made.
pub fn context(request: Request) -> JsResult<Context> {
    builder(request).build()
}

/// A context for `request` whose modules `loader` loads.
///
/// # Errors
///
/// Boa's, if the realm cannot be made.
pub fn context_with_loader<L: ModuleLoader + 'static>(request: Request, loader: Rc<L>) -> JsResult<Context> {
    builder(request).module_loader(loader).build()
}

fn builder(request: Request) -> ContextBuilder {
    ContextBuilder::new()
        .host_hooks(Rc::new(Hooks { utc_offset: request.utc_offset }))
        .clock(Rc::new(FixedClock::from_millis(request.clock)))
}
