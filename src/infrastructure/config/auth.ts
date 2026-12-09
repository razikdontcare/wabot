import {AnyBulkWriteOperation, Binary, Collection} from 'mongodb';
import {
    AuthenticationCreds,
    AuthenticationState,
    BufferJSON,
    initAuthCreds,
    proto,
    SignalDataSet,
    SignalDataTypeMap,
    SignalKeyStore
} from 'baileys';
import {BotConfig, log} from './config.js';
import {getMongoClient} from './mongo.js';

export interface AuthDocument {
    _id: string;
    data?: Binary | null;
}

/**
 * Signal key types whose `${type}-` prefix collides with a longer type name.
 * Listing the shorter type must exclude keys belonging to the longer type.
 */
const TYPES_WITH_PREFIX_COLLISIONS: ReadonlyArray<keyof SignalDataTypeMap> = [
    'sender-key',
    'sender-key-memory',
];

export const serializeAuthData = (data: unknown): Binary => {
    return new Binary(Buffer.from(JSON.stringify(data, BufferJSON.replacer)));
};

export const deserializeAuthData = <T>(data: unknown): T | null => {
    try {
        if (data === null || data === undefined) {
            return null;
        }
        if (data instanceof Binary) {
            return JSON.parse(data.toString(), BufferJSON.reviver) as T;
        }
        return data as T;
    } catch (error) {
        log.error('Deserialization error:', error);
        return null;
    }
};

const retryOperation = async <T>(
    operation: () => Promise<T>,
    maxRetries: number = 3,
    delayMs: number = 1000
): Promise<T> => {
    let lastError: Error | null = null;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
        try {
            return await operation();
        } catch (error) {
            lastError = error instanceof Error ? error : new Error(String(error));
            log.warn(`Database operation failed (attempt ${attempt}/${maxRetries}):`, lastError.message);

            if (attempt < maxRetries) {
                log.info(`Retrying in ${delayMs}ms...`);
                await new Promise((resolve) => setTimeout(resolve, delayMs));
                delayMs *= 1.5;
            }
        }
    }

    throw lastError || new Error('Operation failed after multiple retries');
};

const decodeSignalValue = <T extends keyof SignalDataTypeMap>(
    type: T,
    docId: string,
    rawData: unknown
): SignalDataTypeMap[T] | null => {
    let value = deserializeAuthData<SignalDataTypeMap[T]>(rawData);

    if (value && type === 'app-state-sync-key') {
        if (typeof value !== 'object') {
            log.warn('Skipping malformed app-state-sync-key value for id:', docId);
            return null;
        }

        value = proto.Message.AppStateSyncKeyData.create(
            value as unknown as proto.Message.IAppStateSyncKeyData
        ) as unknown as SignalDataTypeMap[T];
    }

    return value;
};

const getPrefixBounds = (type: keyof SignalDataTypeMap) => {
    const prefix = `${type}-`;
    // ASCII '.' (46) immediately follows '-' (45), giving an exact B-tree range scan on `_id`.
    const upperBound = `${type}.`;
    const longerPrefixes = TYPES_WITH_PREFIX_COLLISIONS.filter(
        (other) => other !== type && other.startsWith(prefix)
    ).map((other) => `${other}-`);
    return {prefix, upperBound, longerPrefixes};
};

export type MongoKeysCollection = Pick<
    Collection<AuthDocument>,
    'find' | 'bulkWrite' | 'updateOne' | 'deleteOne' | 'deleteMany'
>;

export const createMongoKeyStore = (
    getKeysCollection: () => Promise<MongoKeysCollection>
): SignalKeyStore => ({
    get: async <T extends keyof SignalDataTypeMap>(
        type: T,
        ids: string[]
    ): Promise<{ [_: string]: SignalDataTypeMap[T] }> => {
        const data: { [_: string]: SignalDataTypeMap[T] } = {};

        if (!ids.length) return data;

        const prefix = `${type}-`;

        try {
            const keysCollection = await getKeysCollection();
            const docs = await retryOperation(
                () =>
                    keysCollection
                        .find({
                            _id: {$in: ids.map((id) => `${prefix}${id}`)},
                        })
                        .toArray(),
                3,
                800
            );

            for (const doc of docs) {
                if (!doc._id.startsWith(prefix)) continue;
                const id = doc._id.slice(prefix.length);
                const value = decodeSignalValue(type, doc._id, doc.data);
                if (value !== null) {
                    data[id] = value;
                }
            }
        } catch (error) {
            log.error(`Failed to get keys for type ${type}:`, error);
        }

        return data;
    },
    set: async (data: SignalDataSet) => {
        if (!data || Object.keys(data).length === 0) {
            return;
        }

        const keysCollection = await getKeysCollection();
        const bulkOps: AnyBulkWriteOperation<AuthDocument>[] = [];

        for (const category in data) {
            const typedCategory = category as keyof SignalDataTypeMap;
            const categoryData = data[typedCategory];

            if (categoryData) {
                for (const id in categoryData) {
                    const value = categoryData[id];
                    const key = `${typedCategory}-${id}`;

                    if (value !== undefined && value !== null) {
                        bulkOps.push({
                            updateOne: {
                                filter: {_id: key},
                                update: {
                                    $set: {
                                        data: serializeAuthData(value),
                                    },
                                },
                                upsert: true,
                            },
                        });
                    } else {
                        bulkOps.push({
                            deleteOne: {
                                filter: {_id: key},
                            },
                        });
                    }
                }
            }
        }

        if (bulkOps.length > 0) {
            try {
                await retryOperation(() => keysCollection.bulkWrite(bulkOps), 3, 800);
            } catch (error) {
                log.error('Failed to bulk write keys:', error);

                log.warn('Attempting individual key writes as fallback...');
                for (const op of bulkOps) {
                    try {
                        if ('updateOne' in op) {
                            await retryOperation(
                                () =>
                                    keysCollection.updateOne(
                                        op.updateOne.filter,
                                        op.updateOne.update,
                                        {upsert: true}
                                    ),
                                2,
                                500
                            );
                        } else if ('deleteOne' in op) {
                            await retryOperation(
                                () => keysCollection.deleteOne(op.deleteOne.filter),
                                2,
                                500
                            );
                        }
                    } catch (individualError) {
                        const targetId =
                            'updateOne' in op
                                ? op.updateOne.filter._id
                                : 'deleteOne' in op
                                  ? op.deleteOne.filter._id
                                  : 'unknown';
                        log.error(`Failed to write key ${String(targetId)}:`, individualError);
                    }
                }
            }
        }
    },
    clear: async () => {
        const keysCollection = await getKeysCollection();
        await retryOperation(() => keysCollection.deleteMany({}), 3, 800);
    },
    listIds: async function* <T extends keyof SignalDataTypeMap>(
        type: T
    ): AsyncIterable<string> {
        const {prefix, upperBound, longerPrefixes} = getPrefixBounds(type);
        const keysCollection = await getKeysCollection();
        const cursor = keysCollection.find(
            {
                _id: {$gte: prefix, $lt: upperBound},
                data: {$ne: null},
            },
            {projection: {_id: 1}}
        );

        try {
            for await (const doc of cursor) {
                if (longerPrefixes.some((p) => doc._id.startsWith(p))) {
                    continue;
                }
                yield doc._id.slice(prefix.length);
            }
        } finally {
            await cursor.close().catch(() => {});
        }
    },
    list: async function* <T extends keyof SignalDataTypeMap>(
        type: T
    ): AsyncIterable<readonly [id: string, value: SignalDataTypeMap[T]]> {
        const {prefix, upperBound, longerPrefixes} = getPrefixBounds(type);
        const keysCollection = await getKeysCollection();
        const cursor = keysCollection.find({
            _id: {$gte: prefix, $lt: upperBound},
            data: {$ne: null},
        });

        try {
            for await (const doc of cursor) {
                if (longerPrefixes.some((p) => doc._id.startsWith(p))) {
                    continue;
                }
                const id = doc._id.slice(prefix.length);
                const value = decodeSignalValue(type, doc._id, doc.data);
                if (value !== null) {
                    yield [id, value] as const;
                }
            }
        } finally {
            await cursor.close().catch(() => {});
        }
    },
});

export const useMongoDBAuthState = async (
    dbName: string = BotConfig.sessionName,
    collectionPrefix: string = 'auth_'
): Promise<{
    state: AuthenticationState;
    saveCreds: () => Promise<void>;
    removeCreds: () => Promise<void>;
    close: () => Promise<void>;
}> => {
    log.debug('Connecting to ' + dbName + ' database');
    log.debug('Using collection prefix: ' + collectionPrefix);
    await getMongoClient();
    log.info('MongoDB connection established successfully');

    const getCollections = async () => {
        const activeClient = await getMongoClient();
        const db = activeClient.db(dbName);
        return {
            creds: db.collection<AuthDocument>(`${collectionPrefix}creds`),
            keys: db.collection<AuthDocument>(`${collectionPrefix}keys`),
        };
    };

    // Initialize credentials with retry mechanism
    let creds: AuthenticationCreds;
    try {
        const collections = await getCollections();
        const credsDoc = await retryOperation(() => collections.creds.findOne({_id: 'creds'}), 3, 800);

        creds = credsDoc?.data
            ? deserializeAuthData<AuthenticationCreds>(credsDoc.data) || initAuthCreds()
            : initAuthCreds();
        log.info('WhatsApp credentials loaded successfully');
    } catch (error) {
        log.warn('Failed to load credentials, initializing new ones:', error);
        creds = initAuthCreds();
    }

    const keys = createMongoKeyStore(async () => (await getCollections()).keys);

    return {
        state: {
            creds,
            keys,
        },
        saveCreds: async () => {
            try {
                const collections = await getCollections();
                await retryOperation(
                    () =>
                        collections.creds.updateOne(
                            {_id: 'creds'},
                            {$set: {data: serializeAuthData(creds)}},
                            {upsert: true}
                        ),
                    3,
                    800
                );
            } catch (error) {
                log.error('Failed to save credentials:', error);
                throw error;
            }
        },
        removeCreds: async () => {
            try {
                const collections = await getCollections();
                await Promise.all([
                    retryOperation(() => collections.creds.deleteMany({}), 3, 800),
                    retryOperation(() => collections.keys.deleteMany({}), 3, 800),
                ]);
                log.info('WhatsApp credentials deleted successfully');
                Object.assign(creds, initAuthCreds());
            } catch (error) {
                log.error('Failed to remove credentials:', error);
                throw error;
            }
        },
        close: async () => {
            log.info('Auth service cleanup completed (shared connection remains open)');
        },
    };
};
