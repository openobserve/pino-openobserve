import { OpenobserveTransport } from "../src/index";

describe("OpenobserveTransport", () => {
  /**
   * Valid options for the OpenobserveTransport
   * @property {string} url The url of the OpenObserve API
   * @property {string} organization The name of the organization
   * @property {string} streamName The name of the stream
   * @property {AuthOptions} auth The options for the basic auth
   */
  const validOptions = {
    url: "http://mockurl.com",
    organization: "test-org",
    streamName: "test-stream",
    auth: { username: "test-user", password: "test-pass" },
  };

  /**
   * The instance of the OpenobserveTransport class
   */
  let transport: OpenobserveTransport;

  const originalFetch = global.fetch;
  const originalLog = console.log;
  const originalError = console.error;

  /**
   * This method is called before each test. It resets the mocks and
   * initializes a new instance of the OpenobserveTransport class with
   * the valid options.
   */
  beforeEach(() => {
    jest.clearAllMocks();
    transport = new OpenobserveTransport(validOptions); // Ensure transport is initialized here
  });

  /**
   * This method is called after each test. It clears all timers and
   * calls the destroy method of the OpenobserveTransport class to
   * ensure that any timers and event listeners are cleaned up.
   */
  afterEach(() => {
    jest.clearAllTimers(); // Clear timers after each test
    jest.useRealTimers();
    transport.destroy(); // Call the destroy method
    global.fetch = originalFetch;
    console.log = originalLog;
    console.error = originalError;
  });

  /**
   * Test case to verify that an error is thrown when required options are missing.
   * The OpenobserveTransport constructor should raise an error if 'url', 'organization',
   * or 'streamName' are not provided in the options.
   */
  it("should throw an error if required options are missing", () => {
    // Attempt to instantiate OpenobserveTransport with missing options
    expect(() => {
      new OpenobserveTransport({} as any); // This should cause an error due to missing required fields
    }).toThrow(
      "OpenObserve Pino: Missing required options: url, organization, or streamName"
    );
  });

  /**
   * This test case verifies that an error is thrown when the required 'organization'
   * option is missing. The test creates an instance of the OpenobserveTransport class
   * with an options object that is missing the 'organization' field.
   */
  it("should throw an error if required options are missing (organization)", () => {
    // Test for missing 'organization' option
    const incompleteOptions = { ...validOptions, organization: "" };

    expect(() => {
      new OpenobserveTransport(incompleteOptions); // Instantiate the class
    }).toThrow(
      "OpenObserve Pino: Missing required options: url, organization, or streamName"
    );
  });

  /**
   * Test case to verify that an error is thrown when the required 'streamName'
   * option is missing. The test creates an instance of the OpenobserveTransport class
   * with an options object that is missing the 'streamName' field.
   */
  it("should throw an error if required options are missing (streamName)", () => {
    // Test for missing 'streamName' option
    const incompleteOptions = { ...validOptions, streamName: "" };

    // Attempt to instantiate OpenobserveTransport with missing 'streamName' option
    expect(() => {
      new OpenobserveTransport(incompleteOptions); // Instantiate the class
    }).toThrow(
      "OpenObserve Pino: Missing required options: url, organization, or streamName"
    );
  });

  /**
   * Verifies that the OpenobserveTransport class initializes with default options
   * when only the required options are provided.
   */
  it("should initialize with default options", () => {
    const transportWithDefaults = new OpenobserveTransport(validOptions);

    // Verify that the class instantiated successfully
    expect(transportWithDefaults).toBeTruthy();

    // Verify the default values for the options that are not provided
    expect((transportWithDefaults as any).options.batchSize).toBe(100);
    expect((transportWithDefaults as any).options.timeThreshold).toBe(300000);
    expect((transportWithDefaults as any).options.silentSuccess).toBe(false);
    expect((transportWithDefaults as any).options.silentError).toBe(false);
  });

  /**
   * Verifies that the OpenobserveTransport class correctly creates the API URL
   * during initialization.
   */
  it("should correctly create API URL", () => {
    // Spy on the private 'createApiUrl' method to check if it was called
    const spyCreateApiUrl = jest.spyOn(
      OpenobserveTransport.prototype as any,
      "createApiUrl"
    );

    // Instantiate the class
    transport = new OpenobserveTransport(validOptions);

    // Verify that the private method was called
    expect(spyCreateApiUrl).toHaveBeenCalled();
  });

  /**
   * Verifies that the OpenobserveTransport class pushes logs to the internal buffer
   * on _transform and calls scheduleSendLogs.
   */
  it("should push logs to buffer on _transform and call scheduleSendLogs", async () => {
    // Use fake timers to control async behavior
    jest.useFakeTimers();

    // Mock a successful response
    // Mock the fetch response
    global.fetch = jest.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify({ successful: 1 }), {
          status: 200,
          statusText: "OK",
          headers: {
            "Content-Type": "application/json",
          },
        })
      )
    );

    // Spy on the 'scheduleSendLogs' method to check if it was called
    const scheduleSendLogsSpy = jest.spyOn(
      transport as any,
      "scheduleSendLogs"
    );

    // Mock the callback passed to _transform
    const callback = jest.fn();

    // Simulate calling _transform and passing a callback
    transport._transform({ message: "test log" }, "utf-8", callback);

    // Wait for any promises to resolve
    await Promise.resolve(); // Wait for any microtasks to complete

    // Check if the log was pushed into the internal buffer (logs array)
    expect(transport["logs"]).toHaveLength(1);

    // Fast-forward all timers to 5 minutes in the future
    jest.advanceTimersByTime(5 * 60 * 1000);

    // Ensure 'scheduleSendLogs' was called after _transform
    expect(scheduleSendLogsSpy).toHaveBeenCalledTimes(1);

    // Verify that the callback was called
    expect(callback).toHaveBeenCalled();
  });

  /**
   * Verifies that the OpenobserveTransport class sends logs immediately if the buffer size
   * exceeds the batch size.
   */
  it("should send logs immediately if buffer exceeds batch size", async () => {
    jest.useFakeTimers();

    // Mock a successful response
    global.fetch = jest.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify({ successful: 1 }), {
          status: 200,
          statusText: "OK",
          headers: {
            "Content-Type": "application/json",
          },
        })
      )
    );

    // Spy on the 'sendLogs' method to check if it was called
    const sendLogsSpy = jest.spyOn(transport as any, "sendLogs");

    // Push logs to the internal buffer until it exceeds the batch size
    transport["logs"] = new Array(100).fill("log");

    // Call scheduleSendLogs which should call sendLogs since the buffer size exceeds the batch size
    transport["scheduleSendLogs"]();

    // Verify that the sendLogs method was called
    expect(sendLogsSpy).toHaveBeenCalled();
  });

  /**
   * Test case to verify that logs are not sent if apiCallInProgress is true or logs array is empty.
   * Ensures that the sendLogs method does not make a fetch call under these conditions.
   */
  it("should not send logs if apiCallInProgress or logs are empty", async () => {
    // Mock the fetch function to simulate a successful API response
    global.fetch = jest.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify({ successful: 1 }), {
          status: 200,
          statusText: "OK",
          headers: {
            "Content-Type": "application/json",
          },
        })
      )
    );

    const fetchMock = fetch as jest.MockedFunction<typeof fetch>;

    // Set apiCallInProgress to true and attempt to send logs
    // Expect fetch not to be called due to apiCallInProgress being true
    transport["apiCallInProgress"] = true;
    await transport["sendLogs"]();
    expect(fetchMock).not.toHaveBeenCalled();

    // Set apiCallInProgress to false and logs array to empty
    // Attempt to send logs and expect fetch not to be called due to empty logs array
    transport["apiCallInProgress"] = false;
    transport["logs"] = [];
    await transport["sendLogs"]();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  /**
   * Test case to verify that logs are sent to the OpenObserve API and
   * that a success message is logged if the response is OK.
   */
  it("should send logs and log success if response is ok", async () => {
    // Use fake timers to control async behavior
    jest.useFakeTimers();

    // Mock the fetch function to simulate a successful API response
    global.fetch = jest.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify({ successful: 1 }), {
          status: 200,
          statusText: "OK",
          headers: {
            "Content-Type": "application/json",
          },
        })
      )
    );

    // Store the mock fetch function in a variable
    const fetchMock = fetch as jest.MockedFunction<typeof fetch>;

    // Mock the response of the fetch function to simulate a successful response
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ statusText: "ok" }), { status: 200 })
    );

    // Mock the console.log function to verify that it is called
    console.log = jest.fn();

    // Set the internal logs array to contain two logs
    transport["logs"] = ["log1", "log2"];

    // Call the sendLogs method to send the logs to the OpenObserve API
    await transport["sendLogs"]();

    // Verify that the fetch function was called with the correct arguments
    expect(fetchMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        method: "POST",
        body: "log1\nlog2\n",
      })
    );

    // Verify that the console.log function was called with a success message
    expect(console.log).toHaveBeenCalledWith("successful: ", {
      statusText: "ok",
    });
  });

  /**
   * Test case to verify that an error is logged to the console if sending
   * logs to the OpenObserve API fails and the silentError option is false.
   */
  it("should log error if send fails and silentError is false", async () => {

    // Mock the fetch function to simulate a successful API response
    global.fetch = jest.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify({ successful: 1 }), {
          status: 200,
          statusText: "OK",
          headers: {
            "Content-Type": "application/json",
          },
        })
      )
    );

    // Store the mock fetch function in a variable
    const fetchMock = fetch as jest.MockedFunction<typeof fetch>;

    // Mock the response of the fetch function to simulate a network error
    fetchMock.mockRejectedValue(new Error("Network error"));

    // Mock the console.error function to verify that it is called
    console.error = jest.fn();

    // Set the internal logs array to contain one log
    transport["logs"] = ["log1"];

    // Call the sendLogs method to send the logs to the OpenObserve API
    await transport["sendLogs"]();

    // Verify that the console.error function was called with an error message
    expect(console.error).toHaveBeenCalledWith(
      "Failed to send logs:",
      expect.any(Error)
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  /**
   * Test case to verify that the silentSuccess and silentError options are respected.
   * Logs should not be printed to the console when these options are set to true.
   */
  it("should respect silentSuccess and silentError options", async () => {
    // Cast fetch as a mocked function and set up a successful response
    global.fetch = jest.fn();
    const fetchMock = fetch as jest.MockedFunction<typeof fetch>;
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ statusText: "ok" }), { status: 200 })
    );

    // Mock console.log and console.error to verify their calls
    console.log = jest.fn();
    console.error = jest.fn();

    // Create an instance of OpenobserveTransport with silentSuccess and silentError enabled
    const silentTransport = new OpenobserveTransport({
      ...validOptions,
      silentSuccess: true,
      silentError: true,
    });

    // Set the logs array and call sendLogs
    silentTransport["logs"] = ["log1"];
    await silentTransport["sendLogs"]();

    // Verify that console.log was not called due to silentSuccess being true
    expect(console.log).not.toHaveBeenCalled();

    // Set up fetch to simulate a network error
    fetchMock.mockRejectedValue(new Error("Network error"));

    // Set the logs array and call sendLogs
    silentTransport["logs"] = ["log2"];
    await silentTransport["sendLogs"]();

    // Verify that console.error was not called due to silentError being true
    expect(console.error).not.toHaveBeenCalled();
  });

  /**
   * Test case to verify that a non-200 response status is handled as an error.
   * The console.error function should be called with the error message and status code.
   */
  it("should handle non-200 response status as error", async () => {

    // Mock the fetch function to simulate a 500 Internal Server Error response
    global.fetch = jest.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify({ failed: 1 }), {
          status: 500,
          statusText: "Internal Server Error",
          headers: {
            "Content-Type": "application/json",
          },
        })
      )
    );

    const fetchMock = fetch as jest.MockedFunction<typeof fetch>;
    fetchMock.mockResolvedValue(
      new Response(null, { status: 500, statusText: "Internal Server Error" })
    );
    // Mock the console.error function to verify that it is called
    console.error = jest.fn();

    // Set the logs array and call sendLogs
    transport["logs"] = ["log1"];
    await transport["sendLogs"]();

    // Verify that console.error was called with the error message and status code
    expect(console.error).toHaveBeenCalledWith(
      "Failed to send logs:",
      500,
      "Internal Server Error"
    );
  });

  /**
   * Verifies that each log is sent with its pino `time` as `_timestamp`, and that the batch
   * goes out one timeThreshold after its first log however many logs follow.
   */
  it("should send each log's time as _timestamp one threshold after the first log", () => {
    jest.useFakeTimers();
    const fetchMock = jest.fn(() => Promise.resolve(new Response("{}")));
    global.fetch = fetchMock as any;
    const timed = new OpenobserveTransport({ ...validOptions, timeThreshold: 1000, silentSuccess: true });

    const a = '{"level":30,"time":1700000000000,"msg":"a"}\n';
    const b = '{"level":30,"time":"2023-11-14T22:13:20.500Z","msg":"b"}\n';
    const c = '{"level":30,"time":1700000000600,"msg":"c","time":42}\n';
    const d = '{"level":30,"time":42,"msg":"d"}\n';
    timed._transform(a + b.slice(0, 30), "utf-8", jest.fn());
    jest.advanceTimersByTime(600);
    timed._transform(b.slice(30) + c + d, "utf-8", jest.fn());
    jest.advanceTimersByTime(400);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body: string = (fetchMock.mock.calls[0] as any[])[1].body;
    expect(body.trim().split("\n").map((line) => JSON.parse(line)._timestamp)).toEqual([
      1700000000000, "2023-11-14T22:13:20.500Z", 1700000000600, undefined,
    ]);
    timed.destroy();
  });

  /**
   * Verifies that batchSize counts whole lines, so a line split across two chunks
   * is sent in one piece rather than cut between two requests.
   */
  it("should send a line split across chunks in one piece", async () => {
    jest.useRealTimers();
    const fetchMock = jest.fn(() => Promise.resolve(new Response("{}")));
    global.fetch = fetchMock as any;
    const split = new OpenobserveTransport({ ...validOptions, batchSize: 1, silentSuccess: true });

    const a = '{"level":30,"msg":"a"}\n';
    const b = '{"level":30,"msg":"b"}\n';
    const c = Buffer.from('{"level":30,"msg":"é"}\n');
    const cut = c.indexOf("é") + 1;
    split._transform(a + b.slice(0, 10), "utf-8", jest.fn());
    split._transform(b.slice(10), "utf-8", jest.fn());
    split._transform(c.subarray(0, cut), "utf-8", jest.fn());
    split._transform(c.subarray(cut), "utf-8", jest.fn());
    await new Promise<void>((resolve) => split.end(resolve));

    const bodies = fetchMock.mock.calls.map((call: any[]) => call[1].body);
    expect(bodies[0]).toBe(a);
    expect(bodies.join("")).toBe(a + b + c.toString());
    for (const body of bodies) {
      expect(() => body.trim().split("\n").map((l: string) => JSON.parse(l))).not.toThrow();
    }
    split.destroy();
  });

  /**
   * Verifies that logs still buffered when the stream ends are sent before it closes,
   * which is what pino waits for when the app exits.
   */
  it("should send buffered logs when the stream ends", async () => {
    jest.useRealTimers();
    const fetchMock = jest.fn(() => Promise.resolve(new Response("{}")));
    global.fetch = fetchMock as any;
    const ending = new OpenobserveTransport({ ...validOptions, timeThreshold: 60000, silentSuccess: true });
    const closed = new Promise((resolve) => ending.on("close", resolve));

    ending.write('{"level":30,"msg":"a"}\n');
    ending.write('{"level":30,"msg":"b"}\n');
    ending.end();
    await closed;

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((fetchMock.mock.calls[0] as any[])[1].body).toBe(
      '{"level":30,"msg":"a"}\n{"level":30,"msg":"b"}\n'
    );
  });

  /**
   * Verifies that a 200 response reporting failed records is logged as an error,
   * not as a success.
   */
  it("should report records rejected in a 200 response as an error", async () => {
    const result = {
      code: 200,
      status: [{ name: "s", successful: 1, failed: 1, error: "Can't parse timestamp" }],
    };
    global.fetch = jest.fn(() => Promise.resolve(new Response(JSON.stringify(result))));
    console.log = jest.fn();
    console.error = jest.fn();

    transport["logs"] = ["a", "b"];
    await transport["sendLogs"]();

    expect(console.error).toHaveBeenCalledWith("OpenObserve rejected some logs:", result.status);
    expect(console.log).not.toHaveBeenCalled();
  });

  /**
   * Verifies that the backlog left at shutdown goes out in batches capped by size, not by
   * batchSize, so it can be sent within the time pino allows the worker at exit.
   */
  it("should drain the backlog in size-capped batches when the stream ends", async () => {
    jest.useRealTimers();
    const fetchMock = jest.fn(() => Promise.resolve(new Response("{}")));
    global.fetch = fetchMock as any;
    const backlog = new OpenobserveTransport({ ...validOptions, timeThreshold: 60000, silentSuccess: true });

    const line = `{"level":30,"msg":"${"x".repeat(2000)}"}\n`;
    for (let i = 0; i < 3000; i++) backlog._transform(line, "utf-8", jest.fn());
    await new Promise<void>((resolve) => backlog.end(resolve));

    const sizes = fetchMock.mock.calls.map((call: any[]) => call[1].body.split("\n").length - 1);
    expect(sizes[0]).toBe(100);
    expect(sizes.length).toBe(3);
    expect(sizes.reduce((a: number, b: number) => a + b, 0)).toBe(3000);
  });

  /**
   * Verifies that a 2xx response with an empty body counts as a success.
   */
  it("should treat an empty 2xx response as a success", async () => {
    global.fetch = jest.fn(() => Promise.resolve(new Response(null, { status: 204 })));
    console.log = jest.fn();
    console.error = jest.fn();
    const quiet = new OpenobserveTransport({ ...validOptions, silentSuccess: true });

    quiet["logs"] = ["a"];
    await quiet["sendLogs"]();

    expect(console.error).not.toHaveBeenCalled();
    quiet.destroy();
  });

  /**
   * Verifies that a batch a proxy rejects as too large is split until each part fits.
   */
  it("should split a batch rejected with 413 and resend the halves", async () => {
    const received: string[] = [];
    global.fetch = jest.fn((_url: string, init: RequestInit) => {
      const body = init.body as string;
      if (body.length > 250) return Promise.resolve(new Response("", { status: 413 }));
      received.push(...body.trim().split("\n"));
      return Promise.resolve(new Response("{}"));
    }) as unknown as typeof fetch;
    console.error = jest.fn();
    const lines = Array.from({ length: 8 }, (_, i) => `{"i":${i},"msg":"${"x".repeat(80)}"}`);

    transport["logs"] = [...lines];
    await transport["sendLogs"]();

    expect(received).toEqual(lines);
    expect(console.error).not.toHaveBeenCalled();
  });

  /**
   * Verifies that a single line over the proxy limit is reported, not retried forever.
   */
  it("should report a single line rejected with 413", async () => {
    global.fetch = jest.fn(() => Promise.resolve(new Response("", { status: 413 }))) as unknown as typeof fetch;
    console.error = jest.fn();

    transport["logs"] = ["a", "b"];
    await transport["sendLogs"]();

    expect(global.fetch).toHaveBeenCalledTimes(3);
    expect(console.error).toHaveBeenCalledTimes(2);
  });

  /**
   * Verifies that the drain cap counts the `_timestamp` added to each line.
   */
  it("should keep drain batches under the cap after adding _timestamp", async () => {
    jest.useRealTimers();
    const fetchMock = jest.fn((_url: string, _init: RequestInit) => Promise.resolve(new Response("{}")));
    global.fetch = fetchMock as unknown as typeof fetch;
    const capped = new OpenobserveTransport({ ...validOptions, batchSize: 1000, silentSuccess: true });
    capped["maxBatchBytes"] = 1000;

    const line = `{"level":30,"time":1700000000000,"msg":"${"x".repeat(60)}"}\n`;
    for (let i = 0; i < 100; i++) capped._transform(line, "utf-8", jest.fn());
    await new Promise<void>((resolve) => capped.end(resolve));

    const bodies = fetchMock.mock.calls.map((call) => call[1].body as string);
    expect(bodies.every((body) => Buffer.byteLength(body) <= 1000)).toBe(true);
    expect(bodies.join("").trim().split("\n").length).toBe(100);
  });

  /**
   * Verifies that the backlog goes out over several requests at once when the stream ends.
   */
  it("should drain with several requests in flight", async () => {
    jest.useRealTimers();
    let inFlight = 0;
    let maxInFlight = 0;
    global.fetch = jest.fn(async () => {
      maxInFlight = Math.max(maxInFlight, ++inFlight);
      await new Promise((resolve) => setTimeout(resolve, 10));
      inFlight--;
      return new Response("{}");
    }) as unknown as typeof fetch;
    const backlog = new OpenobserveTransport({ ...validOptions, batchSize: 1000, silentSuccess: true });
    backlog["maxBatchBytes"] = 1000;

    for (let i = 0; i < 100; i++) backlog._transform(`{"msg":"${"x".repeat(90)}"}\n`, "utf-8", jest.fn());
    await new Promise<void>((resolve) => backlog.end(resolve));

    expect(maxInFlight).toBe(4);
  });

  /**
   * Verifies that an empty 2xx response logs its status rather than a blank result.
   */
  it("should log the status of an empty 2xx response", async () => {
    global.fetch = jest.fn(() => Promise.resolve(new Response(null, { status: 204, statusText: "No Content" }))) as unknown as typeof fetch;
    console.log = jest.fn();

    transport["logs"] = ["a"];
    await transport["sendLogs"]();

    expect(console.log).toHaveBeenCalledWith("successful: ", "204 No Content");
  });

  /**
   * Verifies that once a 413 shows the proxy limit, later normal batches stay under it.
   */
  it("should keep normal batches under the size a 413 revealed", async () => {
    const statuses: number[] = [];
    global.fetch = jest.fn((_url: string, init: RequestInit) => {
      const status = (init.body as string).length > 250 ? 413 : 200;
      statuses.push(status);
      return Promise.resolve(new Response("{}", { status }));
    }) as unknown as typeof fetch;
    const lines = Array.from({ length: 8 }, (_, i) => `{"i":${i},"msg":"${"x".repeat(80)}"}`);

    transport["logs"] = [...lines];
    await transport["sendLogs"]();
    statuses.length = 0;
    transport["logs"] = [...lines];
    await transport["sendLogs"]();

    expect(statuses).not.toContain(413);
  });

  /**
   * Verifies that an object write stays its own record even while a partial line is held.
   */
  it("should not join an object write to a held partial line", () => {
    const direct = new OpenobserveTransport({ ...validOptions, timeThreshold: 60000 });

    direct._transform('{"a":1', "utf-8", jest.fn());
    direct._transform({ b: 2 }, "utf-8", jest.fn());
    direct._transform("}\n", "utf-8", jest.fn());

    expect(direct["logs"]).toEqual(['{"b":2}', '{"a":1}']);
    direct.destroy();
  });

  /**
   * Verifies that a batch is sent once more after a 5xx.
   */
  it("should retry a batch once after a 5xx", async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response("{}"));
    global.fetch = fetchMock as unknown as typeof fetch;
    console.error = jest.fn();

    transport["logs"] = ["a"];
    await transport["sendLogs"]();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(console.error).not.toHaveBeenCalled();
  });

  /**
   * Verifies that a stalled server ends the drain at the deadline and reports what was left.
   */
  it("should stop the drain at the exit deadline and report the logs left", async () => {
    jest.useFakeTimers();
    global.fetch = jest.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) =>
          init.signal!.addEventListener("abort", () => reject(new Error("aborted")))
        )
    ) as unknown as typeof fetch;
    console.error = jest.fn();
    const stalled = new OpenobserveTransport({ ...validOptions, batchSize: 1000 });
    stalled["maxBatchBytes"] = 1;

    for (let i = 0; i < 10; i++) stalled._transform(`{"i":${i}}\n`, "utf-8", jest.fn());
    const ended = new Promise<void>((resolve) => stalled.end(resolve));
    await jest.advanceTimersByTimeAsync(9000);
    await ended;

    expect(global.fetch).toHaveBeenCalledTimes(4);
    expect(console.error).toHaveBeenCalledWith("Failed to send logs:", 6, "still buffered at the exit deadline");
  });

  /**
   * Verifies that ending the stream waits for a request already in flight.
   */
  it("should finish ending only after the request in flight", async () => {
    let respond: (response: Response) => void = () => undefined;
    global.fetch = jest.fn(() => new Promise<Response>((resolve) => (respond = resolve))) as unknown as typeof fetch;
    const inFlight = new OpenobserveTransport({ ...validOptions, silentSuccess: true });

    inFlight["logs"] = ["a"];
    inFlight["sendLogs"]();
    let ended = false;
    inFlight.end(() => (ended = true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(ended).toBe(false);

    respond(new Response("{}"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(ended).toBe(true);
  });

  /**
   * Verifies that ending the stream clears the timer and sends a last line with no newline.
   */
  it("should clear the timer and send the trailing partial line on end", async () => {
    const fetchMock = jest.fn((_url: string, _init: RequestInit) => Promise.resolve(new Response("{}")));
    global.fetch = fetchMock as unknown as typeof fetch;
    const tail = new OpenobserveTransport({ ...validOptions, timeThreshold: 60000, silentSuccess: true });

    tail.write(Buffer.from('{"a":1}\n{"b":2}'));
    expect(tail["timer"]).not.toBeNull();
    await new Promise<void>((resolve) => tail.end(resolve));

    expect(tail["timer"]).toBeNull();
    expect(fetchMock.mock.calls[0][1].body).toBe('{"a":1}\n{"b":2}\n');
  });

  /**
   * Verifies that silentError also hides records rejected in a 200 response.
   */
  it("should not report rejected records when silentError is true", async () => {
    const result = { code: 200, status: [{ name: "s", successful: 0, failed: 1 }] };
    global.fetch = jest.fn(() => Promise.resolve(new Response(JSON.stringify(result)))) as unknown as typeof fetch;
    console.error = jest.fn();
    const quiet = new OpenobserveTransport({ ...validOptions, silentError: true });

    quiet["logs"] = ["a"];
    await quiet["sendLogs"]();

    expect(console.error).not.toHaveBeenCalled();
    quiet.destroy();
  });

  /**
   * Verifies that destroying the stream removes its beforeExit listener and pending timer.
   */
  it("should remove the beforeExit listener and timer on destroy", () => {
    const before = process.listenerCount("beforeExit");
    const temp = new OpenobserveTransport({ ...validOptions, timeThreshold: 60000 });
    temp._transform("a\n", "utf-8", jest.fn());
    expect(process.listenerCount("beforeExit")).toBe(before + 1);

    temp.destroy();

    expect(process.listenerCount("beforeExit")).toBe(before);
    expect(temp["timer"]).toBeNull();
  });

  /**
   * Verifies that a batch due after the exit deadline (a 413 half, say) is reported, not sent.
   */
  it("should not send a batch after the exit deadline", async () => {
    global.fetch = jest.fn() as unknown as typeof fetch;
    console.error = jest.fn();

    transport["drainDeadline"] = Date.now() - 1;
    await transport["post"](["a", "b"]);

    expect(global.fetch).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith("Failed to send logs:", 2, "not sent before the exit deadline");
  });

  /**
   * Verifies that an object write with no JSON form is skipped instead of breaking later batches.
   */
  it("should skip an object write that has no JSON form", () => {
    const direct = new OpenobserveTransport({ ...validOptions, timeThreshold: 60000 });

    direct._transform(() => undefined, "utf-8", jest.fn());
    direct._transform({ a: 1 }, "utf-8", jest.fn());

    expect(direct["logs"]).toEqual(['{"a":1}']);
    direct.destroy();
  });

  /**
   * Verifies that destroying the stream aborts the request in flight and sends nothing more.
   */
  it("should abort the request in flight and send nothing more after destroy", async () => {
    global.fetch = jest.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) =>
          init.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))
        )
    ) as unknown as typeof fetch;
    console.error = jest.fn();
    const temp = new OpenobserveTransport({ ...validOptions, batchSize: 1, timeThreshold: 10 });

    temp["logs"] = ["a", "b"];
    const sending = temp["sendLogs"]();
    temp.destroy();
    await sending;
    await new Promise((resolve) => setTimeout(resolve, 600));

    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(temp["timer"]).toBeNull();
  });

  /**
   * Verifies that a 500, which may follow a stored batch, is not retried.
   */
  it("should not retry a 500", async () => {
    global.fetch = jest.fn(() => Promise.resolve(new Response(null, { status: 500 }))) as unknown as typeof fetch;
    console.error = jest.fn();

    transport["logs"] = ["a"];
    await transport["sendLogs"]();

    expect(global.fetch).toHaveBeenCalledTimes(1);
  });
});
