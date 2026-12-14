import {Component, ChangeDetectionStrategy} from '@angular/core';
import type {TransferServer} from 'euclid-ndk';

import {dateConversion} from '../../../shared/date-utils.component';
import {EuclidListComponent} from '../../../shared/list/euclid-list.component';
import {EUCLID_LIST_IMPORTS} from '../../../shared/list/list-imports';
import {ListFeature} from '../../../shared/list/list-feature';
import {
    DEFAULT_ADDRESS,
    EtsService,
    homePrefixOf,
    perUserHome,
    PROTOCOLS,
    PROTOCOL_SFTP,
    STATE_RUNNING,
} from '../service/ets.service';
import {etsServerListFeature} from './state/ets-server-list.state';
import {textOf} from '../../../shared/resource-add/resource-add.component';

/**
 * The transfer servers: FTP and SFTP in front of a bucket.
 *
 * What a client sees when it logs in is a bucket's objects, so a server is a listener and a set of
 * rules about who may reach it rather than storage of its own. The bucket column is the one to read
 * first: two servers over the same bucket are two doors into one room.
 *
 * `state` against `desiredState` works as it does in EAP - asking a server to start records what is
 * wanted and the manager acts on it, so the two differing is an ordinary moment rather than a fault.
 */
@Component({
    selector: 'ets-server-list',
    templateUrl: './ets-server-list.component.html',
    styleUrls: ['../../../shared/list/list.component.scss'],
    standalone: true,
    changeDetection: ChangeDetectionStrategy.Eager,
    imports: [EUCLID_LIST_IMPORTS],
})
export class EtsServerListComponent extends EuclidListComponent<TransferServer> {

    override readonly feature: ListFeature<TransferServer> = etsServerListFeature;
    override readonly columns = ['serverId', 'protocol', 'listen', 'bucketName', 'state', 'created', 'actions'];

    /** What a sortable column is called on the record, where the column shows more than one field. */
    protected override readonly sortFields: Record<string, string> = {listen: 'port', bucketName: 'bucketName'};

    protected readonly dateConversion = dateConversion;
    protected readonly running = STATE_RUNNING;

    constructor(private readonly etsService: EtsService) {
        super();
    }

    /** Where the server listens, as a client would be told to connect. */
    listen(server: TransferServer): string {
        return `${server.address || DEFAULT_ADDRESS}:${server.port}`;
    }

    /**
     * Opens what a client of this server would find: the bucket's objects, at the home the server roots
     * its sessions in.
     *
     * The files themselves, in other words - a client sees a bucket's objects and nothing else, so the
     * object browser is the same view by another door, with the same upload, download and delete. What
     * it is not is a session: a page cannot log in over FTP or SFTP, so this neither tests the listener
     * nor checks who may reach it. The RUI's Connect dialog is the thing that does, with raw sockets and
     * libssh, which a browser has neither of.
     *
     * Opened at the fixed part of the home rather than at a client's own, because a home is a template:
     * see {@link homePrefixOf}. The breadcrumb goes up from there, which is right for an administrator
     * looking at a bucket and wrong only for a client, who is not the one looking.
     */
    showFiles(server: TransferServer): void {
        void this.router.navigate(['/esm-bucket-list', 'objects', server.bucketErn], {
            queryParams: {folder: homePrefixOf(server.homeDirectory)},
        });
    }

    /** What the files button says it will show, which depends on how the home is written. */
    filesTooltip(server: TransferServer): string {
        const prefix = homePrefixOf(server.homeDirectory);
        const where = prefix === '' ? `the root of ${server.bucketName}` : `${prefix} in ${server.bucketName}`;
        const whose = perUserHome(server.homeDirectory)
            ? ' Each client has a home of its own under it, named after the user that logged in.'
            : ' Every client of this server shares it.';
        return `Browse the files a client sees: ${where}.${whose}`
            + ' The bucket behind the server, not a login over its protocol.';
    }

    /** The port cannot be guessed and the bucket has to exist, which is why the dialog says so. */
    createServer(): void {
        this.addThen(
            'Create transfer server',
            [
                {name: 'serverId', label: 'Server ID', required: true},
                {name: 'protocol', label: 'Protocol', type: 'select', options: PROTOCOLS, value: PROTOCOL_SFTP},
                {
                    name: 'bucket',
                    label: 'Bucket',
                    required: true,
                    hint: 'The bucket a client sees. A name, not an ERN, and it has to exist.',
                },
                {name: 'port', label: 'Port', type: 'number', required: true},
                {
                    name: 'homeDirectory',
                    label: 'Home directory',
                    hint: 'The key prefix a session starts in. Empty is the root of the bucket.',
                },
                {
                    name: 'address',
                    label: 'Bind address',
                    value: DEFAULT_ADDRESS,
                    hint: 'What the listener binds.',
                },
            ],
            values => this.etsService.createServer(
                textOf(values['serverId']),
                textOf(values['bucket']),
                Number(values['port']),
                {
                    protocol: textOf(values['protocol']),
                    address: textOf(values['address']),
                    homeDirectory: textOf(values['homeDirectory']),
                },
            ),
            'Transfer server created',
            'Create',
        );
    }

    /** Asks it to start, or to stop. The manager acts on it; the state follows on a later reload. */
    toggleServer(server: TransferServer): void {
        const running = server.state === STATE_RUNNING;
        this.run(
            running
                ? this.etsService.stopServer(server.serverId)
                : this.etsService.startServer(server.serverId),
            running ? 'Asked to stop' : 'Asked to start',
        );
    }

    /**
     * Removes the server.
     *
     * The bucket it served is left alone, which is worth saying: deleting a door is not deleting the
     * room, and somebody deleting a server to clear out files would be deleting the wrong thing.
     */
    deleteServer(server: TransferServer): void {
        this.confirmThen(
            {
                title: 'Delete transfer server',
                message: server.state === STATE_RUNNING
                    ? `${server.serverId} is running on port ${server.port}. Delete it and drop the listener? The bucket ${server.bucketName} and everything in it are left alone.`
                    : `Delete ${server.serverId}? The bucket ${server.bucketName} and everything in it are left alone.`,
            },
            this.etsService.deleteServer(server.serverId),
            'Transfer server deleted',
        );
    }
}
